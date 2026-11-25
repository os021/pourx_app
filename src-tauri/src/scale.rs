//! Finds the scale, keeps it connected, and forwards decoded readings.
//! See `docs/modules/scale.md`.

use std::future::Future;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::mpsc;
use tokio::time::Instant;
use ts_rs::TS;

use crate::protocol::{Reading, decode};

/// How long one scan runs before the supervisor starts a new one.
pub const SCAN_TIMEOUT: Duration = Duration::from_secs(10);
const BACKOFF_START: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(10);

/// Connection state, as the frontend sees it.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(tag = "state", rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/")]
pub enum Status {
    Scanning,
    Connecting,
    Connected,
    Disconnected,
    Error { message: String },
}

/// A reading with the time it arrived.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/")]
pub struct ReadingEvent {
    /// Milliseconds since the app started (monotonic).
    #[ts(type = "number")]
    pub t_ms: u64,
    pub reading: Reading,
}

/// What a connected link delivers.
#[derive(Debug, Clone, PartialEq)]
pub enum LinkEvent {
    Data(Vec<u8>),
    Disconnected,
}

/// A way to reach the scale: real Bluetooth, or a replay of a capture.
pub trait ScaleLink: Send + Sync + 'static {
    /// Scan until a device named "POURX" is seen or `timeout` passes; `Ok(None)` on timeout.
    fn find(
        &self,
        timeout: Duration,
    ) -> impl Future<Output = Result<Option<String>, String>> + Send;
    /// Connect and subscribe to the weight characteristic; events arrive on `tx` until
    /// `Disconnected` (or `tx` is dropped).
    fn connect(
        &self,
        address: &str,
        tx: mpsc::Sender<LinkEvent>,
    ) -> impl Future<Output = Result<(), String>> + Send;
}

/// Where the supervisor reports to (the Tauri app, or a test recorder).
pub trait Sink: Send + Sync + 'static {
    fn status(&self, s: Status);
    fn reading(&self, r: ReadingEvent);
}

/// Delay between attempts: 1 s, doubling, at most 10 s (SCL-3).
#[derive(Debug)]
pub struct Backoff {
    next: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self::new()
    }
}

impl Backoff {
    pub fn new() -> Self {
        Self {
            next: BACKOFF_START,
        }
    }

    pub fn next_delay(&mut self) -> Duration {
        let d = self.next;
        self.next = (self.next * 2).min(BACKOFF_MAX);
        d
    }

    pub fn reset(&mut self) {
        self.next = BACKOFF_START;
    }
}

/// Keeps the scale connected forever (SCL-1..4). Never returns.
pub async fn run<L: ScaleLink, S: Sink>(link: L, sink: S, clock: Instant) -> ! {
    let mut backoff = Backoff::new();
    loop {
        if let Err(message) = session(&link, &sink, clock, &mut backoff).await {
            log::warn!("scale: {message}");
            sink.status(Status::Error { message });
        }
        tokio::time::sleep(backoff.next_delay()).await;
    }
}

/// One scan → connect → stream → disconnect cycle.
async fn session<L: ScaleLink, S: Sink>(
    link: &L,
    sink: &S,
    clock: Instant,
    backoff: &mut Backoff,
) -> Result<(), String> {
    sink.status(Status::Scanning);
    let address = loop {
        if let Some(a) = link.find(SCAN_TIMEOUT).await? {
            break a;
        }
    };

    sink.status(Status::Connecting);
    let (tx, mut rx) = mpsc::channel(64);
    link.connect(&address, tx).await?;
    sink.status(Status::Connected);
    backoff.reset();

    while let Some(event) = rx.recv().await {
        match event {
            LinkEvent::Data(bytes) => match decode(&bytes) {
                Ok(reading) => sink.reading(ReadingEvent {
                    t_ms: u64::try_from(clock.elapsed().as_millis()).unwrap_or(u64::MAX),
                    reading,
                }),
                Err(e) => log::warn!("scale: dropped notification {bytes:02x?}: {e}"),
            },
            LinkEvent::Disconnected => break,
        }
    }
    sink.status(Status::Disconnected);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    const PHONE: [u8; 8] = [0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00];
    const EMPTY: [u8; 8] = [0xff, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00];

    /// What one `connect` call does: fail, or succeed and then deliver these events.
    type ConnectScript = Result<Vec<LinkEvent>, String>;
    /// What one `find` call returns.
    type FindScript = Result<Option<String>, String>;

    /// A link that plays a script. When a script runs out, the call never returns, so the
    /// supervisor parks and the test can inspect the sink.
    #[derive(Clone, Default)]
    struct FakeLink {
        finds: Arc<Mutex<VecDeque<FindScript>>>,
        connects: Arc<Mutex<VecDeque<ConnectScript>>>,
    }

    impl FakeLink {
        fn new(finds: Vec<FindScript>, connects: Vec<ConnectScript>) -> Self {
            Self {
                finds: Arc::new(Mutex::new(finds.into())),
                connects: Arc::new(Mutex::new(connects.into())),
            }
        }
    }

    impl ScaleLink for FakeLink {
        async fn find(&self, _timeout: Duration) -> Result<Option<String>, String> {
            let next = self.finds.lock().unwrap().pop_front();
            match next {
                Some(r) => r,
                None => std::future::pending().await,
            }
        }

        async fn connect(&self, _address: &str, tx: mpsc::Sender<LinkEvent>) -> Result<(), String> {
            let next = self.connects.lock().unwrap().pop_front();
            match next {
                Some(Ok(events)) => {
                    tokio::spawn(async move {
                        for e in events {
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            if tx.send(e).await.is_err() {
                                return;
                            }
                        }
                        // Keep the link open until the supervisor drops it.
                        tx.closed().await;
                    });
                    Ok(())
                }
                Some(Err(e)) => Err(e),
                None => std::future::pending().await,
            }
        }
    }

    #[derive(Clone, Default)]
    struct Recorder {
        statuses: Arc<Mutex<Vec<Status>>>,
        readings: Arc<Mutex<Vec<ReadingEvent>>>,
    }

    impl Sink for Recorder {
        fn status(&self, s: Status) {
            self.statuses.lock().unwrap().push(s);
        }
        fn reading(&self, r: ReadingEvent) {
            self.readings.lock().unwrap().push(r);
        }
    }

    impl Recorder {
        fn statuses(&self) -> Vec<Status> {
            self.statuses.lock().unwrap().clone()
        }
        fn readings(&self) -> Vec<ReadingEvent> {
            self.readings.lock().unwrap().clone()
        }
    }

    /// Runs the supervisor on (paused) virtual time for `secs` seconds.
    async fn drive(link: FakeLink, secs: u64) -> Recorder {
        let rec = Recorder::default();
        let task = tokio::spawn(run(link, rec.clone(), Instant::now()));
        tokio::time::sleep(Duration::from_secs(secs)).await;
        task.abort();
        rec
    }

    fn data(b: &[u8]) -> LinkEvent {
        LinkEvent::Data(b.to_vec())
    }

    /// True if `needle` appears in `hay` in order (not necessarily adjacent).
    fn in_order(hay: &[Status], needle: &[Status]) -> bool {
        let mut it = hay.iter();
        needle.iter().all(|n| it.any(|h| h == n))
    }

    #[tokio::test(start_paused = true)]
    async fn scl_1_scans_then_connects() {
        let link = FakeLink::new(vec![Ok(Some("A".into()))], vec![Ok(vec![])]);
        let rec = drive(link, 5).await;
        assert_eq!(
            rec.statuses(),
            vec![Status::Scanning, Status::Connecting, Status::Connected]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn scl_1_scan_timeout_keeps_scanning() {
        let link = FakeLink::new(vec![Ok(None), Ok(Some("A".into()))], vec![Ok(vec![])]);
        let rec = drive(link, 5).await;
        assert_eq!(
            rec.statuses(),
            vec![Status::Scanning, Status::Connecting, Status::Connected]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn scl_2_forwards_readings() {
        let link = FakeLink::new(
            vec![Ok(Some("A".into()))],
            vec![Ok(vec![data(&EMPTY), data(&PHONE)])],
        );
        let rec = drive(link, 5).await;
        let r = rec.readings();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].reading.weight_g, 0.0);
        assert_eq!(r[1].reading.weight_g, 182.0);
        assert!(r[1].t_ms >= r[0].t_ms);
        assert!(r[1].t_ms > 0);
    }

    #[tokio::test(start_paused = true)]
    async fn scl_2_drops_invalid() {
        let link = FakeLink::new(
            vec![Ok(Some("A".into()))],
            vec![Ok(vec![data(&EMPTY), data(&[1, 2, 3]), data(&PHONE)])],
        );
        let rec = drive(link, 5).await;
        assert_eq!(rec.readings().len(), 2);
        assert_eq!(rec.statuses().last(), Some(&Status::Connected));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_3_reconnects_after_disconnect() {
        let link = FakeLink::new(
            vec![Ok(Some("A".into())), Ok(Some("A".into()))],
            vec![
                Ok(vec![data(&PHONE), LinkEvent::Disconnected]),
                Ok(vec![data(&PHONE)]),
            ],
        );
        let rec = drive(link, 30).await;
        assert!(in_order(
            &rec.statuses(),
            &[
                Status::Connected,
                Status::Disconnected,
                Status::Scanning,
                Status::Connecting,
                Status::Connected,
            ]
        ));
        assert_eq!(rec.readings().len(), 2);
    }

    #[test]
    fn scl_3_backoff() {
        let mut b = Backoff::new();
        let secs: Vec<u64> = (0..6).map(|_| b.next_delay().as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 10, 10]);
        b.reset();
        assert_eq!(b.next_delay(), Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_4_errors_retry() {
        let link = FakeLink::new(
            vec![Err("adapter off".into()), Ok(Some("A".into()))],
            vec![Ok(vec![])],
        );
        let rec = drive(link, 30).await;
        assert!(in_order(
            &rec.statuses(),
            &[
                Status::Error {
                    message: "adapter off".into()
                },
                Status::Scanning,
                Status::Connected,
            ]
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_4_connect_error_retries() {
        let link = FakeLink::new(
            vec![Ok(Some("A".into())), Ok(Some("A".into()))],
            vec![Err("connect failed".into()), Ok(vec![])],
        );
        let rec = drive(link, 30).await;
        assert!(in_order(
            &rec.statuses(),
            &[
                Status::Connecting,
                Status::Error {
                    message: "connect failed".into()
                },
                Status::Connected,
            ]
        ));
    }
}
