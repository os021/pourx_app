//! Tauri wiring: registers the Bluetooth plugin, starts the scale supervisor, and forwards its
//! statuses and readings to the frontend as events. No logic beyond wiring.

pub mod blec_link;
pub mod protocol;
pub mod replay;
pub mod scale;

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot};

use scale::{ReadingEvent, Request, Sink, Status};

pub const EVENT_STATUS: &str = "scale://status";
pub const EVENT_READING: &str = "scale://reading";

const SCALE_STOPPED: &str = "Scale stopped";

/// The last status, so a reloaded frontend can catch up.
#[derive(Clone)]
struct LastStatus(Arc<Mutex<Status>>);

/// Sends uploads and slot reads to the scale supervisor.
pub struct ScaleRequests(pub mpsc::Sender<Request>);

struct TauriSink {
    app: AppHandle,
    last: LastStatus,
}

impl Sink for TauriSink {
    fn status(&self, s: Status) {
        log::info!("scale: {s:?}");
        *self.last.0.lock().unwrap_or_else(|p| p.into_inner()) = s.clone();
        let _ = self.app.emit(EVENT_STATUS, s);
    }

    fn reading(&self, r: ReadingEvent) {
        log::debug!("scale: {:>7.1} g {:?}", r.reading.weight_g, r.reading.trend);
        let _ = self.app.emit(EVENT_READING, r);
    }
}

#[tauri::command]
fn get_status(last: State<'_, LastStatus>) -> Status {
    last.0.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

#[tauri::command]
async fn upload_recipe(
    slot: u8,
    id: String,
    stages: Vec<protocol::Stage>,
    requests: State<'_, ScaleRequests>,
) -> Result<(), String> {
    let id = protocol::id_from_hex(&id)?;
    let (done, rx) = oneshot::channel();
    requests
        .0
        .send(Request::Upload {
            slot,
            id,
            stages,
            done,
        })
        .await
        .map_err(|_| SCALE_STOPPED.to_string())?;
    rx.await.map_err(|_| SCALE_STOPPED.to_string())?
}

#[tauri::command]
async fn read_slots(requests: State<'_, ScaleRequests>) -> Result<[Option<String>; 3], String> {
    let (done, rx) = oneshot::channel();
    requests
        .0
        .send(Request::ReadSlots { done })
        .await
        .map_err(|_| SCALE_STOPPED.to_string())?;
    let ids = rx.await.map_err(|_| SCALE_STOPPED.to_string())??;
    Ok(ids.map(|id| id.as_ref().map(protocol::id_to_hex)))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();
    // POURX_FAKE_SCALE=1 replays the plain-mode capture, =lgm the light-guide brew.
    let fake = std::env::var("POURX_FAKE_SCALE")
        .ok()
        .filter(|v| v == "1" || v == "lgm");

    let mut builder = tauri::Builder::default();
    if fake.is_none() {
        builder = builder.plugin(tauri_plugin_blec::init());
    }
    builder
        .setup(move |app| {
            let last = LastStatus(Arc::new(Mutex::new(Status::Scanning)));
            app.manage(last.clone());
            let (requests_tx, requests) = mpsc::channel::<Request>(4);
            app.manage(ScaleRequests(requests_tx));
            let sink = TauriSink {
                app: app.handle().clone(),
                last,
            };
            let clock = tokio::time::Instant::now();
            tauri::async_runtime::spawn(async move {
                match fake.as_deref() {
                    Some("lgm") => {
                        log::info!("scale: POURX_FAKE_SCALE=lgm, replaying a light-guide brew");
                        scale::run(replay::ReplayLink::lgm(), sink, clock, requests).await
                    }
                    Some(_) => {
                        log::info!("scale: POURX_FAKE_SCALE=1, replaying the capture");
                        scale::run(replay::ReplayLink::bundled(), sink, clock, requests).await
                    }
                    None => scale::run(blec_link::BlecLink, sink, clock, requests).await,
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            upload_recipe,
            read_slots
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
