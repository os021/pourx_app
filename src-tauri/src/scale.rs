//! Finds the scale, keeps it connected, and forwards decoded readings.
//! See `docs/modules/scale.md`.

use std::future::Future;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::mpsc::error::TryRecvError;
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use ts_rs::TS;

use crate::protocol::{
    Char, GuideStep, Packet, Reading, RecipeId, Stage, decode, encode_read_slot, encode_upload,
    is_allowed, parse_slot_id,
};

/// How long one scan runs before the supervisor starts a new one.
pub const SCAN_TIMEOUT: Duration = Duration::from_secs(10);
const BACKOFF_START: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(10);
/// How long one write waits for the scale's reply on CTL (RCP-7).
pub const REPLY_TIMEOUT: Duration = Duration::from_secs(3);
/// After a timeout, how long the exchange keeps listening for the late reply so it is dropped
/// instead of being taken as the answer to the next write.
pub const LATE_REPLY_GRACE: Duration = Duration::from_secs(2);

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
    /// A notification on the control characteristic: the reply to a write.
    Reply(Vec<u8>),
    Disconnected,
}

/// Work the app asks the supervisor to do over the live connection.
#[derive(Debug)]
pub enum Request {
    /// Upload a recipe into slot 0-3 (RCP-7).
    Upload {
        slot: u8,
        id: RecipeId,
        stages: Vec<Stage>,
        done: oneshot::Sender<Result<(), String>>,
    },
    /// Read the ids in slots 1-3 (RCP-10).
    ReadSlots {
        done: oneshot::Sender<Result<[Option<RecipeId>; 3], String>>,
    },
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
    /// Writes `bytes` to a write characteristic of the connected scale. The reply, if any,
    /// arrives as `LinkEvent::Reply` on the `tx` given to `connect`.
    fn write(
        &self,
        address: &str,
        char: Char,
        bytes: &[u8],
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

/// Answer to every request while no session is connected (RCP-8).
pub const NOT_CONNECTED: &str = "Not connected";
/// Answer to an upload while the scale is mid-brew (RCP-8).
pub const BREWING: &str = "The scale is brewing";
/// Answer when the slot read back after an upload does not hold the new id (RCP-7).
pub const NOT_STORED: &str = "The scale did not store the recipe";
/// Answer to a request cut short by a disconnect.
pub const DISCONNECTED: &str = "The scale disconnected";

impl Request {
    /// Answers the request with an error.
    fn refuse(self, message: &str) {
        // The asker may have given up; nothing to do then.
        match self {
            Request::Upload { done, .. } => {
                let _ = done.send(Err(message.into()));
            }
            Request::ReadSlots { done } => {
                let _ = done.send(Err(message.into()));
            }
        }
    }
}

/// Keeps the scale connected forever (SCL-1..4) and runs requests while connected (RCP-7,
/// RCP-8, RCP-10). Never returns.
pub async fn run<L: ScaleLink, S: Sink>(
    link: L,
    sink: S,
    clock: Instant,
    mut requests: mpsc::Receiver<Request>,
) -> ! {
    let mut backoff = Backoff::new();
    loop {
        if let Err(message) = session(&link, &sink, clock, &mut backoff, &mut requests).await {
            log::warn!("scale: {message}");
            sink.status(Status::Error { message });
        }
        refusing(tokio::time::sleep(backoff.next_delay()), &mut requests).await;
    }
}

/// Runs `fut` to completion, answering every request that arrives meanwhile with
/// `NOT_CONNECTED`.
async fn refusing<F: Future>(fut: F, requests: &mut mpsc::Receiver<Request>) -> F::Output {
    tokio::pin!(fut);
    loop {
        tokio::select! {
            out = &mut fut => return out,
            Some(req) = requests.recv() => req.refuse(NOT_CONNECTED),
        }
    }
}

/// One scan → connect → stream (and run requests) → disconnect cycle.
async fn session<L: ScaleLink, S: Sink>(
    link: &L,
    sink: &S,
    clock: Instant,
    backoff: &mut Backoff,
    requests: &mut mpsc::Receiver<Request>,
) -> Result<(), String> {
    sink.status(Status::Scanning);
    let address = refusing(
        async {
            loop {
                if let Some(a) = link.find(SCAN_TIMEOUT).await? {
                    break Ok::<_, String>(a);
                }
            }
        },
        requests,
    )
    .await?;

    sink.status(Status::Connecting);
    let (tx, rx) = mpsc::channel(64);
    refusing(link.connect(&address, tx), requests).await?;
    sink.status(Status::Connected);
    backoff.reset();

    let mut conn = Conn {
        link,
        sink,
        clock,
        address,
        rx,
        last: None,
    };
    loop {
        tokio::select! {
            event = conn.rx.recv() => match event {
                Some(LinkEvent::Data(bytes)) => conn.forward(&bytes),
                Some(LinkEvent::Reply(bytes)) => {
                    log::warn!("scale: dropped unexpected reply {}", hex(&bytes));
                }
                Some(LinkEvent::Disconnected) | None => break,
            },
            Some(req) = requests.recv() => {
                if conn.handle(req).await.is_err() {
                    break;
                }
            }
        }
    }
    sink.status(Status::Disconnected);
    Ok(())
}

/// Why an exchange (or a request) stopped.
#[derive(Debug)]
enum Stop {
    /// The step failed; the connection is still up.
    Failed(String),
    /// The link went down; the session must end.
    Disconnected,
}

/// The link went down mid-request.
struct LinkLost;

/// A connected session: forwards readings and runs requests over the link.
struct Conn<'a, L, S> {
    link: &'a L,
    sink: &'a S,
    clock: Instant,
    address: String,
    rx: mpsc::Receiver<LinkEvent>,
    /// The last decoded reading, for the mid-brew check (RCP-8).
    last: Option<Reading>,
}

impl<L: ScaleLink, S: Sink> Conn<'_, L, S> {
    /// Decodes one notification and sends it to the sink (SCL-2).
    fn forward(&mut self, bytes: &[u8]) {
        match decode(bytes) {
            Ok(reading) => {
                self.last = Some(reading);
                self.sink.reading(ReadingEvent {
                    t_ms: u64::try_from(self.clock.elapsed().as_millis()).unwrap_or(u64::MAX),
                    reading,
                });
            }
            Err(e) => log::warn!("scale: dropped notification {bytes:02x?}: {e}"),
        }
    }

    /// Runs one request and answers it. `Err` if the link went down.
    async fn handle(&mut self, req: Request) -> Result<(), LinkLost> {
        let lost = match req {
            Request::Upload {
                slot,
                id,
                stages,
                done,
            } => {
                let r = self.upload(slot, &id, &stages).await;
                let lost = matches!(r, Err(Stop::Disconnected));
                let _ = done.send(r.map_err(Stop::into_message));
                lost
            }
            Request::ReadSlots { done } => {
                let r = self.read_slots().await;
                let lost = matches!(r, Err(Stop::Disconnected));
                let _ = done.send(r.map_err(Stop::into_message));
                lost
            }
        };
        if lost { Err(LinkLost) } else { Ok(()) }
    }

    /// In light-guide mode only ready and done allow uploads: pour, wait and any step not
    /// decoded yet (a stir stage reads as `Unknown`) are mid-brew. Plain mode allows.
    fn brewing(&self) -> bool {
        match self
            .last
            .as_ref()
            .and_then(|r| r.guide.as_ref())
            .map(|g| g.step)
        {
            None | Some(GuideStep::Ready | GuideStep::Done) => false,
            Some(GuideStep::Pour | GuideStep::Wait | GuideStep::Unknown) => true,
        }
    }

    /// Uploads a recipe (RCP-7, RCP-8). Stops at the first bad reply or timeout, never resends.
    async fn upload(&mut self, slot: u8, id: &RecipeId, stages: &[Stage]) -> Result<(), Stop> {
        if self.brewing() {
            return Err(Stop::Failed(BREWING.into()));
        }
        let packets = encode_upload(slot, id, stages).map_err(Stop::Failed)?;
        let read_back = encode_read_slot(slot).map_err(Stop::Failed)?;
        let mut failure = None;
        for (i, p) in packets.iter().enumerate() {
            match self.exchange(p).await {
                Ok(_) => {}
                Err(Stop::Disconnected) => return Err(Stop::Disconnected),
                Err(Stop::Failed(m)) => {
                    if i > 0 {
                        // Best effort: put readings back to 200 ms.
                        let slow = ctl_slow_readings();
                        if let Err(Stop::Disconnected) = self.exchange(&slow).await {
                            return Err(Stop::Disconnected);
                        }
                    }
                    failure = Some(m);
                    break;
                }
            }
        }
        // Read the slot back whatever happened, so the stored id is known.
        let stored = match self.exchange(&read_back).await {
            Ok(reply) => parse_slot_id(&reply),
            Err(Stop::Disconnected) => return Err(Stop::Disconnected),
            Err(Stop::Failed(m)) => {
                log::warn!("scale: {m}");
                None
            }
        };
        match failure {
            Some(m) => Err(Stop::Failed(m)),
            None if stored == Some(*id) => Ok(()),
            None => Err(Stop::Failed(NOT_STORED.into())),
        }
    }

    /// Reads the ids in slots 1-3 (RCP-10).
    async fn read_slots(&mut self) -> Result<[Option<RecipeId>; 3], Stop> {
        let mut out = [None; 3];
        for (slot, id) in (1..=3).zip(out.iter_mut()) {
            let p = encode_read_slot(slot).map_err(Stop::Failed)?;
            let reply = self.exchange(&p).await?;
            *id = Some(parse_slot_id(&reply).ok_or_else(|| {
                Stop::Failed(format!("read slot {slot}: scale answered {}", hex(&reply)))
            })?);
        }
        Ok(out)
    }

    /// Handles the events already waiting, so a reply that came in before a write is never
    /// taken as that write's answer: readings are forwarded, replies logged and dropped.
    fn drain(&mut self) -> Result<(), Stop> {
        loop {
            match self.rx.try_recv() {
                Ok(LinkEvent::Data(bytes)) => self.forward(&bytes),
                Ok(LinkEvent::Reply(bytes)) => {
                    log::warn!("scale: dropped stale reply {}", hex(&bytes));
                }
                Ok(LinkEvent::Disconnected) | Err(TryRecvError::Disconnected) => {
                    return Err(Stop::Disconnected);
                }
                Err(TryRecvError::Empty) => return Ok(()),
            }
        }
    }

    /// After a timeout: waits up to `LATE_REPLY_GRACE` for the late reply and drops it,
    /// forwarding readings meanwhile. A read-slot reply does not say which slot it is for, so
    /// without this a late one could be reported as the next slot's id.
    async fn swallow_late_reply(&mut self) -> Result<(), Stop> {
        let deadline = Instant::now() + LATE_REPLY_GRACE;
        loop {
            match tokio::time::timeout_at(deadline, self.rx.recv()).await {
                Err(_) => return Ok(()),
                Ok(Some(LinkEvent::Data(bytes))) => self.forward(&bytes),
                Ok(Some(LinkEvent::Reply(bytes))) => {
                    log::warn!("scale: dropped late reply {}", hex(&bytes));
                    return Ok(());
                }
                Ok(Some(LinkEvent::Disconnected) | None) => return Err(Stop::Disconnected),
            }
        }
    }

    /// Writes one packet and waits up to `REPLY_TIMEOUT` for its reply, forwarding readings
    /// meanwhile. Only allow-listed bytes are written (RCP-11).
    async fn exchange(&mut self, p: &Packet) -> Result<Vec<u8>, Stop> {
        let step = step_name(p);
        self.drain()?;
        if !is_allowed(p.char, &p.bytes) {
            return Err(Stop::Failed(format!(
                "{step}: refused to write {}",
                hex(&p.bytes)
            )));
        }
        // A write that never completes fails the exchange like a missing reply.
        match tokio::time::timeout(
            REPLY_TIMEOUT,
            self.link.write(&self.address, p.char, &p.bytes),
        )
        .await
        {
            Ok(r) => r.map_err(|e| Stop::Failed(format!("{step}: {e}")))?,
            Err(_) => {
                self.swallow_late_reply().await?;
                return Err(Stop::Failed(format!("{step}: the scale did not answer")));
            }
        }
        let deadline = Instant::now() + REPLY_TIMEOUT;
        loop {
            match tokio::time::timeout_at(deadline, self.rx.recv()).await {
                Err(_) => {
                    self.swallow_late_reply().await?;
                    return Err(Stop::Failed(format!("{step}: the scale did not answer")));
                }
                Ok(Some(LinkEvent::Data(bytes))) => self.forward(&bytes),
                Ok(Some(LinkEvent::Reply(reply))) => {
                    return if reply.starts_with(&p.expect) {
                        Ok(reply)
                    } else {
                        Err(Stop::Failed(format!(
                            "{step}: scale answered {}",
                            hex(&reply)
                        )))
                    };
                }
                Ok(Some(LinkEvent::Disconnected) | None) => return Err(Stop::Disconnected),
            }
        }
    }
}

impl Stop {
    fn into_message(self) -> String {
        match self {
            Stop::Failed(m) => m,
            Stop::Disconnected => DISCONNECTED.into(),
        }
    }
}

/// `0e c8`: readings back to every 200 ms, sent after a failed upload.
fn ctl_slow_readings() -> Packet {
    Packet {
        char: Char::Ctl,
        bytes: vec![0x0e, 0xc8],
        expect: vec![0x60, 0x0e, 0x00],
    }
}

/// A short human label for a packet, used in error messages.
fn step_name(p: &Packet) -> String {
    match (p.char, p.bytes.as_slice()) {
        (Char::Ctl, [0x0e, 0x32]) => "fast readings".into(),
        (Char::Ctl, [0x0e, 0xc8]) => "slow readings".into(),
        (Char::Ctl, [0x06]) => "reset".into(),
        (Char::Ctl, [0x01, ..]) => "select slot".into(),
        (Char::Ctl, [0x08, ..]) => "commit".into(),
        (Char::Ctl, [0x0f, ..]) => "finish".into(),
        (Char::Ctl, [0x07, _, s, ..]) => format!("read slot {s}"),
        (Char::Pkg, [0x00, 0x00, 0x10, ..]) => "recipe id".into(),
        (Char::Pkg, [0x00, 0x01, 0x01, ..]) => "stage count".into(),
        (Char::Pkg, [0x01, i, ..]) => format!("stage {i}"),
        _ => "write".into(),
    }
}

/// Bytes as `60 02 07`.
fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{StageKind, encode_read_slot, encode_upload, id_from_hex};
    use crate::replay::FakeScale;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    const PHONE: [u8; 8] = [0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00];
    const EMPTY: [u8; 8] = [0xff, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00];
    /// How long the fake scale takes to answer a write.
    const REPLY_DELAY: Duration = Duration::from_millis(100);

    /// What one `connect` call does: fail, or succeed and then deliver these events.
    type ConnectScript = Result<Vec<LinkEvent>, String>;
    /// What one `find` call returns.
    type FindScript = Result<Option<String>, String>;

    /// A link that plays a script. When a script runs out, the call never returns, so the
    /// supervisor parks and the test can inspect the sink. Writes are logged and answered by a
    /// `FakeScale` after `REPLY_DELAY`.
    #[derive(Clone)]
    struct FakeLink {
        finds: Arc<Mutex<VecDeque<FindScript>>>,
        connects: Arc<Mutex<VecDeque<ConnectScript>>>,
        /// Spacing of the scripted events.
        gap: Duration,
        scale: Arc<Mutex<FakeScale>>,
        writes: Arc<Mutex<Vec<Vec<u8>>>>,
        tx: Arc<Mutex<Option<mpsc::Sender<LinkEvent>>>>,
        /// The link drops right after this many writes instead of answering the last one.
        drop_after_writes: Option<usize>,
        /// The reply to the write with this 1-based number comes after this delay instead.
        slow_reply: Option<(usize, Duration)>,
        /// The write with this 1-based number never completes.
        hang_write: Option<usize>,
    }

    impl FakeLink {
        fn new(finds: Vec<FindScript>, connects: Vec<ConnectScript>) -> Self {
            Self {
                finds: Arc::new(Mutex::new(finds.into())),
                connects: Arc::new(Mutex::new(connects.into())),
                gap: Duration::from_millis(200),
                scale: Arc::new(Mutex::new(FakeScale::factory())),
                writes: Arc::default(),
                tx: Arc::default(),
                drop_after_writes: None,
                slow_reply: None,
                hang_write: None,
            }
        }

        /// Found and connected once; the link then sends `events`.
        fn connected(events: Vec<LinkEvent>) -> Self {
            Self::new(vec![Ok(Some("A".into()))], vec![Ok(events)])
        }

        fn writes(&self) -> Vec<Vec<u8>> {
            self.writes.lock().unwrap().clone()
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
                    *self.tx.lock().unwrap() = Some(tx.clone());
                    let gap = self.gap;
                    tokio::spawn(async move {
                        for e in events {
                            tokio::time::sleep(gap).await;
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

        async fn write(&self, _address: &str, char: Char, bytes: &[u8]) -> Result<(), String> {
            let n = {
                let mut w = self.writes.lock().unwrap();
                w.push(bytes.to_vec());
                w.len()
            };
            if self.hang_write == Some(n) {
                std::future::pending::<()>().await;
            }
            let tx = self.tx.lock().unwrap().clone().ok_or("not connected")?;
            let event = if self.drop_after_writes == Some(n) {
                Some(LinkEvent::Disconnected)
            } else {
                self.scale
                    .lock()
                    .unwrap()
                    .answer(char, bytes)
                    .map(LinkEvent::Reply)
            };
            let delay = match self.slow_reply {
                Some((at, d)) if at == n => d,
                _ => REPLY_DELAY,
            };
            if let Some(event) = event {
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let _ = tx.send(event).await;
                });
            }
            Ok(())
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

    /// Runs the supervisor on (paused) virtual time for `secs` seconds, with no requests.
    async fn drive(link: FakeLink, secs: u64) -> Recorder {
        let rec = Recorder::default();
        let (_, requests) = mpsc::channel(1);
        let task = tokio::spawn(run(link, rec.clone(), Instant::now(), requests));
        tokio::time::sleep(Duration::from_secs(secs)).await;
        task.abort();
        rec
    }

    /// Starts the supervisor and waits `settle_ms` (virtual) so it can connect.
    async fn start(link: &FakeLink, settle_ms: u64) -> (Recorder, mpsc::Sender<Request>) {
        let rec = Recorder::default();
        let (tx, requests) = mpsc::channel(4);
        tokio::spawn(run(link.clone(), rec.clone(), Instant::now(), requests));
        tokio::time::sleep(Duration::from_millis(settle_ms)).await;
        (rec, tx)
    }

    fn test_id() -> RecipeId {
        id_from_hex("95d62a0ffa59498383a183fc027a76a9").unwrap()
    }

    fn test_stages() -> Vec<Stage> {
        let st = |kind, t, w| Stage {
            kind,
            time_s: t,
            weight_g: w,
        };
        vec![
            st(StageKind::Start, 0.0, 0.0),
            st(StageKind::Pour, 10.0, 30.0),
            st(StageKind::Wait, 20.0, 30.0),
            st(StageKind::Pour, 35.0, 60.0),
        ]
    }

    /// The bytes of each upload packet for `test_id` / `test_stages` into slot 1.
    fn upload_bytes() -> Vec<Vec<u8>> {
        encode_upload(1, &test_id(), &test_stages())
            .unwrap()
            .into_iter()
            .map(|p| p.bytes)
            .collect()
    }

    fn read_slot_1() -> Vec<u8> {
        encode_read_slot(1).unwrap().bytes
    }

    async fn upload(tx: &mpsc::Sender<Request>) -> Result<(), String> {
        let (done, rx) = oneshot::channel();
        tx.send(Request::Upload {
            slot: 1,
            id: test_id(),
            stages: test_stages(),
            done,
        })
        .await
        .unwrap();
        rx.await.expect("request dropped without an answer")
    }

    async fn read_slots(tx: &mpsc::Sender<Request>) -> Result<[Option<RecipeId>; 3], String> {
        let (done, rx) = oneshot::channel();
        tx.send(Request::ReadSlots { done }).await.unwrap();
        rx.await.expect("request dropped without an answer")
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
    async fn rcp_7_upload_ok() {
        let link = FakeLink::connected(vec![]);
        let (_rec, tx) = start(&link, 1000).await;
        assert_eq!(upload(&tx).await, Ok(()));
        let mut want = upload_bytes();
        want.push(read_slot_1());
        assert_eq!(link.writes(), want);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_bad_reply_stops() {
        let link = FakeLink::connected(vec![]);
        link.scale.lock().unwrap().fail_at = Some(4);
        let (_rec, tx) = start(&link, 1000).await;
        let err = upload(&tx).await.unwrap_err();
        assert!(err.contains("stage count"), "{err}");
        assert!(err.contains("60 02 07"), "{err}");
        let mut want = upload_bytes()[..5].to_vec();
        want.push(vec![0x0e, 0xc8]);
        want.push(read_slot_1());
        assert_eq!(link.writes(), want);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_timeout_stops() {
        let link = FakeLink::connected(vec![]);
        link.scale.lock().unwrap().silent_at = Some(2);
        let (_rec, tx) = start(&link, 1000).await;
        let t0 = Instant::now();
        let err = upload(&tx).await.unwrap_err();
        assert!(t0.elapsed() >= REPLY_TIMEOUT, "{:?}", t0.elapsed());
        assert!(err.contains("select slot"), "{err}");
        let mut want = upload_bytes()[..3].to_vec();
        want.push(vec![0x0e, 0xc8]);
        want.push(read_slot_1());
        assert_eq!(link.writes(), want);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_write_timeout_stops() {
        let mut link = FakeLink::connected(vec![]);
        link.hang_write = Some(2);
        let (_rec, tx) = start(&link, 1000).await;
        let t0 = Instant::now();
        let err = tokio::time::timeout(Duration::from_secs(30), upload(&tx))
            .await
            .expect("a write that never completes must time out")
            .unwrap_err();
        assert!(t0.elapsed() >= REPLY_TIMEOUT, "{:?}", t0.elapsed());
        assert!(err.contains("reset"), "{err}");
        assert!(err.contains("did not answer"), "{err}");
        let mut want = upload_bytes()[..2].to_vec();
        want.push(vec![0x0e, 0xc8]);
        want.push(read_slot_1());
        assert_eq!(link.writes(), want);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_readings_flow_during_upload() {
        let mut link = FakeLink::connected(vec![data(&EMPTY); 60]);
        link.gap = Duration::from_millis(50);
        let (rec, tx) = start(&link, 500).await;
        let t0 = Instant::now();
        assert_eq!(upload(&tx).await, Ok(()));
        let took = t0.elapsed();
        assert!(took >= Duration::from_secs(1), "{took:?}");
        tokio::time::sleep(Duration::from_secs(5)).await;
        let readings = rec.readings();
        assert_eq!(readings.len(), 60);
        // Readings arrived while the upload ran, not in a burst afterwards.
        // The supervisor's clock started with `start`, so the upload began at t_ms = 500.
        let start_ms = 500;
        let end_ms = start_ms + u64::try_from(took.as_millis()).unwrap();
        let during = readings
            .iter()
            .filter(|r| r.t_ms > start_ms && r.t_ms < end_ms)
            .count();
        assert!(during >= 18, "only {during} readings during the upload");
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_8_refused_mid_brew() {
        for first in [0x19, 0x12] {
            let link = FakeLink::connected(vec![data(&[first, 0, 0, 0, 0, 0x2c, 0x01, 0])]);
            let (_rec, tx) = start(&link, 1000).await;
            assert_eq!(upload(&tx).await, Err("The scale is brewing".to_string()));
            assert!(link.writes().is_empty(), "{first:02x}");
        }
        // A stir stage (or any step not decoded yet) is mid-brew too.
        let link = FakeLink::connected(vec![data(&[0x17, 0, 0, 0, 0, 0x2c, 0x01, 0])]);
        let (_rec, tx) = start(&link, 1000).await;
        assert_eq!(upload(&tx).await, Err("The scale is brewing".to_string()));
        assert!(link.writes().is_empty(), "unknown step");
        // Ready, done and plain mode allow uploads.
        for first in [0x00, 0x34, 0xff] {
            let link = FakeLink::connected(vec![data(&[first, 0, 0xff, 0xff, 0xff, 0, 0, 0])]);
            let (_rec, tx) = start(&link, 1000).await;
            assert_eq!(upload(&tx).await, Ok(()), "{first:02x}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_8_not_connected() {
        // The scale is never found: the supervisor stays in Scanning.
        let link = FakeLink::new(vec![], vec![]);
        let (rec, tx) = start(&link, 1000).await;
        let t0 = Instant::now();
        assert_eq!(upload(&tx).await, Err("Not connected".to_string()));
        assert_eq!(read_slots(&tx).await, Err("Not connected".to_string()));
        assert!(t0.elapsed() < Duration::from_secs(1));
        assert_eq!(rec.statuses(), vec![Status::Scanning]);
        assert!(link.writes().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_8_not_connected_during_backoff() {
        let link = FakeLink::new(vec![Err("adapter off".into())], vec![]);
        let (_rec, tx) = start(&link, 100).await;
        let t0 = Instant::now();
        assert_eq!(upload(&tx).await, Err("Not connected".to_string()));
        assert!(t0.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_8_disconnect_mid_upload() {
        let mut link = FakeLink::new(vec![Ok(Some("A".into()))], vec![Ok(vec![])]);
        link.drop_after_writes = Some(3);
        let (rec, tx) = start(&link, 1000).await;
        assert_eq!(upload(&tx).await, Err(DISCONNECTED.to_string()));
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(link.writes(), upload_bytes()[..3].to_vec());
        assert!(in_order(
            &rec.statuses(),
            &[Status::Connected, Status::Disconnected, Status::Scanning]
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_10_read_slots() {
        let link = FakeLink::connected(vec![]);
        let (_rec, tx) = start(&link, 1000).await;
        let id = |first| {
            let mut id = [0u8; 16];
            id[0] = first;
            Some(id)
        };
        assert_eq!(read_slots(&tx).await, Ok([id(0x02), id(0x01), id(0x03)]));
        let writes: Vec<Vec<u8>> = (1..=3)
            .map(|s| encode_read_slot(s).unwrap().bytes)
            .collect();
        assert_eq!(link.writes(), writes);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_10_late_reply_not_taken_by_next_read() {
        // The slot-1 reply of the first read arrives 50 ms after its timeout, while the second
        // read (already queued) is waiting for its own slot-1 reply. The second read must get
        // its own replies, never the stale one.
        let mut link = FakeLink::connected(vec![]);
        link.slow_reply = Some((1, REPLY_TIMEOUT + Duration::from_millis(50)));
        let (_rec, tx) = start(&link, 1000).await;
        let (done1, rx1) = oneshot::channel();
        let (done2, rx2) = oneshot::channel();
        tx.send(Request::ReadSlots { done: done1 }).await.unwrap();
        tx.send(Request::ReadSlots { done: done2 }).await.unwrap();
        let err = rx1.await.unwrap().unwrap_err();
        assert!(err.contains("read slot 1"), "{err}");
        let id = |first| {
            let mut id = [0u8; 16];
            id[0] = first;
            Some(id)
        };
        assert_eq!(rx2.await.unwrap(), Ok([id(0x02), id(0x01), id(0x03)]));
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_stray_reply_dropped() {
        let link = FakeLink::connected(vec![
            data(&EMPTY),
            LinkEvent::Reply(vec![0x60, 0x06, 0x00]),
            data(&PHONE),
        ]);
        let (rec, tx) = start(&link, 1000).await;
        assert_eq!(rec.readings().len(), 2);
        assert_eq!(rec.statuses().last(), Some(&Status::Connected));
        // The stray reply is not taken as the answer to a later write.
        assert_eq!(upload(&tx).await, Ok(()));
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
