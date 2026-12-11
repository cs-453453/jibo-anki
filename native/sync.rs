// SPDX-License-Identifier: AGPL-3.0-or-later
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anki::collection::{Collection, CollectionBuilder};
use anki::error::{AnkiError, SyncError, SyncErrorKind};
use anki::sync::collection::normal::{SyncActionRequired, SyncOutput};
use anki::sync::http_client::HttpSyncClient;
use anki::sync::login::{sync_login, SyncAuth};
use anki::sync::media::syncer::MediaSyncer;
use anyhow::{anyhow, bail, Context, Result};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::runtime::Runtime;

#[derive(Serialize, Deserialize)]
pub struct Account {
    email: String,
    key: String,
    endpoint: Option<String>,
}

pub struct Profiles {
    local: PathBuf,
    account: Option<Account>,
    choice: Option<(bool, bool)>,
    runtime: Option<Runtime>,
    client: Option<Client>,
}

pub fn open(path: &Path) -> Result<Collection> {
    Ok(CollectionBuilder::new(path).with_desktop_media_paths().build()?)
}

fn trusted(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && url.host_str().is_some_and(|host| host == "ankiweb.net" || host.ends_with(".ankiweb.net"))
}

fn test_endpoint() -> Option<String> {
    #[cfg(feature = "local-sync-test")]
    return std::env::var("JIBO_ANKI_TEST_SYNC_ENDPOINT").ok();
    #[cfg(not(feature = "local-sync-test"))]
    None
}

fn sync_error(err: AnkiError) -> anyhow::Error {
    if matches!(
        err,
        AnkiError::SyncError { source: SyncError { kind: SyncErrorKind::AuthFailed, .. }, .. }
    ) {
        anyhow!("AnkiWeb rejected the sign-in. Check your email and password, or sign in again.")
    } else if matches!(err, AnkiError::NetworkError { .. }) {
        anyhow!("Could not reach AnkiWeb. Check Jibo’s internet connection and try again.")
    } else {
        anyhow!("AnkiWeb could not complete the sync. Your collection is still on Jibo.")
    }
}

impl Profiles {
    pub fn load(local: PathBuf) -> Result<Self> {
        let account = match fs::read(local.with_file_name("ankiweb.json")) {
            Ok(bytes) => Some(serde_json::from_slice(&bytes).context("Cannot read the saved AnkiWeb session")?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        Ok(Self { local, account, choice: None, runtime: None, client: None })
    }

    fn profile(&self, email: &str) -> PathBuf {
        let hash = Sha256::digest(email.as_bytes());
        self.local.with_file_name(format!("ankiweb-{}.anki2", hex::encode(hash)))
    }

    pub fn path(&self) -> PathBuf {
        self.account.as_ref().map_or_else(|| self.local.clone(), |account| self.profile(&account.email))
    }

    pub fn account(&self) -> Value {
        json!(self.account.as_ref().map(|account| &account.email))
    }

    fn save(&self, account: &Account) -> Result<()> {
        let path = self.local.with_file_name("ankiweb.json");
        let temp = path.with_extension("tmp");
        if temp.exists() { fs::remove_file(&temp)?; }
        let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temp)?;
        serde_json::to_writer(&mut file, account)?;
        file.flush()?;
        file.sync_all()?;
        fs::rename(temp, path)?;
        Ok(())
    }

    fn connection(&mut self) -> Result<()> {
        if self.runtime.is_none() {
            self.runtime = Some(tokio::runtime::Builder::new_current_thread().enable_all().build()?);
        }
        if self.client.is_none() {
            let testing = test_endpoint().is_some();
            let client = Client::builder()
                .https_only(!testing)
                .connect_timeout(Duration::from_secs(12))
                .read_timeout(Duration::from_secs(30))
                .no_proxy()
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if trusted(attempt.url()) && attempt.previous().len() < 5 {
                        attempt.follow()
                    } else {
                        attempt.stop()
                    }
                }))
                .http1_only()
                .build()?;
            self.client = Some(client);
        }
        Ok(())
    }

    pub fn login(&mut self, collection: &mut Option<Collection>, email: String, password: String) -> Result<Value> {
        let email = email.trim().to_lowercase();
        if !email.contains('@') || email.len() > 254 || password.is_empty() || password.len() > 500 {
            bail!("Enter your AnkiWeb email and password.");
        }
        self.connection()?;
        let auth = self.runtime.as_ref().unwrap().block_on(sync_login(
            email.clone(), password, test_endpoint(), self.client.as_ref().unwrap().clone(),
        )).map_err(sync_error)?;
        if auth.hkey.is_empty() { bail!("AnkiWeb did not return a valid session."); }
        let profile = self.profile(&email);
        let replacement = if self.path() == profile { None } else { Some(open(&profile)?) };
        let account = Account { email, key: auth.hkey, endpoint: None };
        self.save(&account)?;
        if let Some(replacement) = replacement { *collection = Some(replacement); }
        self.account = Some(account);
        self.choice = None;
        Ok(self.account())
    }

    pub fn logout(&mut self, collection: &mut Option<Collection>) -> Result<Value> {
        if self.account.is_some() {
            let local = open(&self.local)?;
            fs::remove_file(self.local.with_file_name("ankiweb.json"))?;
            self.account = None;
            self.choice = None;
            *collection = Some(local);
        }
        Ok(Value::Null)
    }

    fn auth(&self) -> Result<SyncAuth> {
        let account = self.account.as_ref().context("Sign in to AnkiWeb first.")?;
        let endpoint = if let Some(test) = test_endpoint() {
            Some(Url::parse(&test)?)
        } else {
            account.endpoint.as_deref().map(Url::parse).transpose()?.filter(trusted)
        };
        Ok(SyncAuth { hkey: account.key.clone(), endpoint, io_timeout_secs: Some(30) })
    }

    fn sync_media(&self, collection: &Collection) -> Result<()> {
        let auth = self.auth()?;
        let client = HttpSyncClient::new(auth, self.client.as_ref().unwrap().clone());
        let mut sync = MediaSyncer::new(collection.media()?, collection.new_progress_handler(), client)?;
        self.runtime.as_ref().unwrap().block_on(sync.sync(None))
            .map_err(|_| anyhow!("Cards synced, but media could not finish. Tap Sync now to retry."))
    }

    pub fn sync(&mut self, collection: &mut Option<Collection>) -> Result<Value> {
        self.choice = None;
        let auth = self.auth()?;
        self.connection()?;
        let SyncOutput { required, new_endpoint, .. } = self.runtime.as_ref().unwrap().block_on(
            collection.as_mut().context("Collection is unavailable")?
                .normal_sync(auth, self.client.as_ref().unwrap().clone()),
        ).map_err(sync_error)?;
        if let Some(endpoint) = new_endpoint.filter(|text| Url::parse(text).is_ok_and(|url| trusted(&url))) {
            let mut account = self.account.take().unwrap();
            account.endpoint = Some(endpoint);
            let saved = self.save(&account);
            self.account = Some(account);
            saved?;
        }
        if let SyncActionRequired::FullSyncRequired { upload_ok, download_ok } = required {
            self.choice = Some((upload_ok, download_ok));
            Ok(json!({"upload": upload_ok, "download": download_ok}))
        } else {
            self.sync_media(collection.as_ref().context("Collection is unavailable")?)?;
            Ok(Value::Null)
        }
    }

    pub fn full_sync(&mut self, collection: &mut Option<Collection>, upload: bool) -> Result<Value> {
        let (can_upload, can_download) = self.choice.take().context("Check AnkiWeb for changes first.")?;
        if (upload && !can_upload) || (!upload && !can_download) {
            bail!("That sync direction is unavailable.");
        }
        let auth = self.auth()?;
        let path = self.path();
        let mut col = collection.take().context("Collection is unavailable")?;
        if !upload {
            let backup = path.with_extension("before-download.anki2");
            let snapshot = col.close(None).map_err(anyhow::Error::from)
                .and_then(|()| {
                    let temporary = backup.with_extension("tmp");
                    fs::copy(&path, &temporary)?;
                    fs::rename(temporary, backup)?;
                    Ok(())
                });
            *collection = Some(open(&path)?);
            snapshot.context("Could not back up the local collection")?;
            col = collection.take().unwrap();
        }
        let client = self.client.as_ref().unwrap().clone();
        let runtime = self.runtime.as_ref().unwrap();
        let result = if upload { runtime.block_on(col.full_upload(auth, client)) }
                     else { runtime.block_on(col.full_download(auth, client)) };
        self.choice = if result.is_err() { Some((can_upload, can_download)) } else { None };
        *collection = Some(open(&path)?);
        result.map_err(sync_error)?;
        self.sync_media(collection.as_ref().context("Collection is unavailable")?)?;
        Ok(Value::Null)
    }
}
