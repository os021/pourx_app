//! The real `ScaleLink`, over Bluetooth LE (`tauri-plugin-blec`: BlueZ on Linux,
//! CoreBluetooth on iOS). The only file that talks to Bluetooth. Listens only: it never
//! writes to the scale. See `docs/modules/scale.md`.

use std::time::Duration;

use tauri_plugin_blec::OnDisconnectHandler;
use tauri_plugin_blec::models::{BleDevice, ScanFilter};
use tokio::sync::mpsc;
use uuid::{Uuid, uuid};

use crate::scale::{LinkEvent, ScaleLink};

/// The name the scale advertises.
pub const SCALE_NAME: &str = "POURX";
/// Standard Weight Scale service, advertised by the scale; used to narrow the scan.
pub const ADVERTISED_SERVICE: Uuid = uuid!("0000181d-0000-1000-8000-00805f9b34fb");
/// The scale's custom service.
pub const SERVICE: Uuid = uuid!("ae811822-15a2-414b-9f8f-8097cc3870b6");
/// Weight/status notifications (read + notify).
pub const WEIGHT: Uuid = uuid!("ae810003-15a2-414b-9f8f-8097cc3870b6");

/// The address of the first device named `POURX` (SCL-1). Never match by address: on iOS it is
/// a per-phone UUID.
pub fn pick_scale(devices: &[BleDevice]) -> Option<String> {
    devices
        .iter()
        .find(|d| d.name == SCALE_NAME)
        .map(|d| d.address.clone())
}

/// Bluetooth LE through `tauri-plugin-blec`'s global handler. The plugin must be registered
/// before the supervisor starts.
#[derive(Debug, Clone, Copy, Default)]
pub struct BlecLink;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl ScaleLink for BlecLink {
    async fn find(&self, timeout: Duration) -> Result<Option<String>, String> {
        let handler = tauri_plugin_blec::get_handler().map_err(err)?;
        if !tauri_plugin_blec::check_permissions(true)
            .await
            .map_err(err)?
        {
            return Err("Bluetooth permission denied".into());
        }
        let (tx, mut rx) = mpsc::channel(8);
        let timeout_ms = u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX);
        handler
            .discover(
                Some(tx),
                timeout_ms,
                ScanFilter::Service(ADVERTISED_SERVICE),
                false,
            )
            .await
            .map_err(err)?;
        let found = tokio::time::timeout(timeout, async {
            while let Some(devices) = rx.recv().await {
                if let Some(address) = pick_scale(&devices) {
                    return Some(address);
                }
            }
            None
        })
        .await
        .unwrap_or(None);
        if let Err(e) = handler.stop_scan().await {
            log::debug!("scale: stop_scan: {e}");
        }
        Ok(found)
    }

    async fn connect(&self, address: &str, tx: mpsc::Sender<LinkEvent>) -> Result<(), String> {
        let handler = tauri_plugin_blec::get_handler().map_err(err)?;
        let on_lost = tx.clone();
        handler
            .connect(
                address,
                OnDisconnectHandler::from_async(move || async move {
                    let _ = on_lost.send(LinkEvent::Disconnected).await;
                }),
                false,
            )
            .await
            .map_err(err)?;
        handler
            .subscribe_to(address, WEIGHT, Some(SERVICE), move |data: Vec<u8>| {
                let _ = tx.try_send(LinkEvent::Data(data));
            })
            .await
            .map_err(err)?;
        log::info!("scale: connected to {address}");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(name: &str, address: &str) -> BleDevice {
        BleDevice {
            address: address.into(),
            name: name.into(),
            is_connected: false,
            is_bonded: false,
            manufacturer_data: Default::default(),
            service_data: Default::default(),
            services: vec![],
            rssi: None,
            tx_power_level: None,
        }
    }

    #[test]
    fn scl_1_picks_by_name() {
        let devices = vec![dev("P mesh", "A"), dev("POURX", "B"), dev("", "C")];
        assert_eq!(pick_scale(&devices), Some("B".to_string()));
        assert_eq!(pick_scale(&[dev("P mesh", "A")]), None);
        assert_eq!(pick_scale(&[]), None);
    }
}
