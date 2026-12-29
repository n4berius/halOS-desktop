//! What only a computer has: its key store and its name.

use crate::keys::{File, KeyStore};

/// The system's key store (Secret Service, Keychain or Credential Manager). Where there is none, as
/// on some small Linux desktops, the file.
pub struct System(pub File);

fn entry() -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("io.github.n4berius.halos", "server")
}

impl KeyStore for System {
    fn load(&self) -> Result<Option<String>, String> {
        match entry().and_then(|e| e.get_password()) {
            Ok(secret) => Ok(Some(secret)),
            Err(_) => self.0.load(),
        }
    }

    fn save(&self, secret: &str) -> Result<(), String> {
        match entry().and_then(|e| e.set_password(secret)) {
            Ok(()) => self.0.clear(),
            Err(_) => {
                // Or an older secret in the store would come back.
                let _ = entry().and_then(|e| e.delete_credential());
                self.0.save(secret)
            }
        }
    }

    fn clear(&self) -> Result<(), String> {
        let stored = entry().and_then(|e| e.delete_credential());
        self.0.clear()?;
        match stored {
            Ok(()) | Err(keyring::Error::NoEntry) | Err(keyring::Error::NoStorageAccess(_)) => {
                Ok(())
            }
            Err(keyring::Error::PlatformFailure(_)) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub fn device_name() -> String {
    let name = gethostname::gethostname().to_string_lossy().into_owned();
    if name.is_empty() {
        "A computer".into()
    } else {
        name
    }
}
