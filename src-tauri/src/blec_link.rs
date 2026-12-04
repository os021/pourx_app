//! The real `ScaleLink`, over Bluetooth LE (`tauri-plugin-blec`: BlueZ on Linux,
//! CoreBluetooth on iOS). The only file that talks to Bluetooth. It subscribes to weight and
//! CTL notifications and writes only what the supervisor asks (verified uploads and slot reads).
//! See `docs/modules/scale.md`.

use std::time::Duration;

use std::future::Future;
use tauri_plugin_blec::OnDisconnectHandler;

use tauri_plugin_blec::models::{AdapterState, BleDevice, ScanFilter};
use tokio::sync::mpsc;
use uuid::{Uuid, uuid};

use tauri_plugin_blec::models::WriteType;

use crate::protocol::Char;
use crate::scale::{LinkEvent, ScaleLink};

/// The name the scale advertises.
pub const SCALE_NAME: &str = "POURX";
/// Standard Weight Scale service, advertised by the scale; used to narrow the scan.
pub const ADVERTISED_SERVICE: Uuid = uuid!("0000181d-0000-1000-8000-00805f9b34fb");
/// The scale's custom service.
pub const SERVICE: Uuid = uuid!("ae811822-15a2-414b-9f8f-8097cc3870b6");
/// Weight/status notifications (read + notify).
pub const WEIGHT: Uuid = uuid!("ae810003-15a2-414b-9f8f-8097cc3870b6");
/// Control characteristic: commands (write with response) and replies (notify).
pub const CTL: Uuid = uuid!("ae810001-15a2-414b-9f8f-8097cc3870b6");
/// Package characteristic: recipe packets (write without response).
pub const PKG: Uuid = uuid!("ae810002-15a2-414b-9f8f-8097cc3870b6");

/// The address of the first device named `POURX` (SCL-1). Never match by address: on iOS it is
/// a per-phone UUID.
pub fn pick_scale(devices: &[BleDevice]) -> Option<String> {
    devices
        .iter()
        .find(|d| d.name == SCALE_NAME)
        .map(|d| d.address.clone())
}

pub const BLUETOOTH_OFF: &str = "Bluetooth is off";
pub const BLUETOOTH_UNAVAILABLE: &str =
    "Bluetooth is unavailable or not allowed. Check Settings › PourX › Bluetooth";

/// How often, and how many times, to look at an adapter that reports `Unknown` before giving up.
/// CoreBluetooth starts in `Unknown` for about 100 ms; iOS also reports a denied permission as
/// `Unknown`.
const STATE_POLL: Duration = Duration::from_millis(100);
const STATE_POLLS: usize = 10;

/// Waits until the adapter is on (SCL-4). Off → `BLUETOOTH_OFF`; still `Unknown` after about a
/// second → `BLUETOOTH_UNAVAILABLE`. Without this, iOS scans silently find nothing forever.
pub async fn adapter_ready<F, Fut>(mut state: F) -> Result<(), String>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = AdapterState>,
{
    for _ in 0..STATE_POLLS {
        match state().await {
            AdapterState::On => return Ok(()),
            AdapterState::Off => return Err(BLUETOOTH_OFF.into()),
            AdapterState::Unknown => tokio::time::sleep(STATE_POLL).await,
        }
    }
    Err(BLUETOOTH_UNAVAILABLE.into())
}

/// Connects, then subscribes. If subscribing fails, runs `cleanup` (disconnect) before returning
/// the error: a scale left connected stops advertising, and the next scan would never find it.
pub async fn link_up<C, S, D, DFut>(connect: C, subscribe: S, cleanup: D) -> Result<(), String>
where
    C: Future<Output = Result<(), String>>,
    S: Future<Output = Result<(), String>>,
    D: FnOnce() -> DFut,
    DFut: Future<Output = ()>,
{
    connect.await?;
    if let Err(e) = subscribe.await {
        cleanup().await;
        return Err(e);
    }
    Ok(())
}

/// Subscribes to weight, then CTL; stops at the first failure.
pub async fn subscribe_both<W, C>(weight: W, ctl: C) -> Result<(), String>
where
    W: Future<Output = Result<(), String>>,
    C: Future<Output = Result<(), String>>,
{
    weight.await?;
    ctl.await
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
        // Asks for permission on Android; always true elsewhere (iOS asks on first use, and a
        // denial shows up as an `Unknown` adapter state below).
        if !tauri_plugin_blec::check_permissions(true)
            .await
            .map_err(err)?
        {
            return Err("Bluetooth permission denied".into());
        }
        adapter_ready(|| handler.get_adapter_state()).await?;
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
        // Each session captures its own sender, so an old session can never receive replies.
        let reply_tx = tx.clone();
        link_up(
            async {
                handler
                    .connect(
                        address,
                        OnDisconnectHandler::from_async(move || async move {
                            let _ = on_lost.send(LinkEvent::Disconnected).await;
                        }),
                        false,
                    )
                    .await
                    .map(|_| ())
                    .map_err(err)
            },
            subscribe_both(
                async {
                    handler
                        .subscribe_to(address, WEIGHT, Some(SERVICE), move |data: Vec<u8>| {
                            let _ = tx.try_send(LinkEvent::Data(data));
                        })
                        .await
                        .map_err(err)
                },
                async {
                    handler
                        .subscribe_to(address, CTL, Some(SERVICE), move |data: Vec<u8>| {
                            let _ = reply_tx.try_send(LinkEvent::Reply(data));
                        })
                        .await
                        .map_err(err)
                },
            ),
            || async {
                if let Err(e) = handler.disconnect_device(address).await {
                    log::warn!("scale: disconnect after failed subscribe: {e}");
                }
            },
        )
        .await?;
        log::info!("scale: connected to {address}");
        Ok(())
    }

    /// CTL is written with response, PKG without.
    async fn write(&self, address: &str, char: Char, bytes: &[u8]) -> Result<(), String> {
        let handler = tauri_plugin_blec::get_handler().map_err(err)?;
        let (uuid, kind) = match char {
            Char::Ctl => (CTL, WriteType::WithResponse),
            Char::Pkg => (PKG, WriteType::WithoutResponse),
        };
        handler
            .send_data_to(address, uuid, Some(SERVICE), bytes, kind)
            .await
            .map_err(err)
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

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Returns the given adapter states one by one (the last one repeats).
    fn states(seq: Vec<AdapterState>) -> impl FnMut() -> std::future::Ready<AdapterState> {
        let mut i = 0;
        move || {
            let s = seq[i.min(seq.len() - 1)].clone();
            i += 1;
            std::future::ready(s)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn scl_4_bluetooth_off_is_error() {
        let r = adapter_ready(states(vec![AdapterState::Off])).await;
        assert_eq!(r, Err(BLUETOOTH_OFF.to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_4_unknown_state_is_error() {
        // iOS reports Unauthorized / Unsupported as Unknown.
        let r = adapter_ready(states(vec![AdapterState::Unknown])).await;
        assert_eq!(r, Err(BLUETOOTH_UNAVAILABLE.to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_4_unknown_then_on_is_ready() {
        // CoreBluetooth starts in Unknown for a moment before powering on.
        let r = adapter_ready(states(vec![
            AdapterState::Unknown,
            AdapterState::Unknown,
            AdapterState::On,
        ]))
        .await;
        assert_eq!(r, Ok(()));
    }

    #[tokio::test]
    async fn scl_1_failed_subscribe_disconnects() {
        let cleaned = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&cleaned);
        let r = link_up(
            async { Ok::<(), String>(()) },
            async { Err::<(), String>("subscribe timed out".into()) },
            || async move {
                c.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await;
        assert_eq!(r, Err("subscribe timed out".to_string()));
        assert_eq!(cleaned.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn rcp_4_connect_subscribes_ctl() {
        let cleaned = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&cleaned);
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (o1, o2) = (Arc::clone(&order), Arc::clone(&order));
        let r = link_up(
            async { Ok::<(), String>(()) },
            subscribe_both(
                async move {
                    o1.lock().unwrap().push("weight");
                    Ok(())
                },
                async move {
                    o2.lock().unwrap().push("ctl");
                    Err("ctl subscribe failed".into())
                },
            ),
            || async move {
                c.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await;
        assert_eq!(r, Err("ctl subscribe failed".to_string()));
        assert_eq!(*order.lock().unwrap(), vec!["weight", "ctl"]);
        assert_eq!(cleaned.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn scl_1_link_up_ok_and_connect_error_need_no_cleanup() {
        let cleaned = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&cleaned);
        let ok = link_up(async { Ok(()) }, async { Ok(()) }, || async {
            unreachable!()
        })
        .await;
        assert_eq!(ok, Ok(()));
        let r = link_up(
            async { Err::<(), String>("connect failed".into()) },
            async { panic!("subscribe must not run after a failed connect") },
            || async move {
                c.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await;
        assert_eq!(r, Err("connect failed".to_string()));
        assert_eq!(cleaned.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn scl_1_picks_by_name() {
        let devices = vec![dev("P mesh", "A"), dev("POURX", "B"), dev("", "C")];
        assert_eq!(pick_scale(&devices), Some("B".to_string()));
        assert_eq!(pick_scale(&[dev("P mesh", "A")]), None);
        assert_eq!(pick_scale(&[]), None);
    }
}
