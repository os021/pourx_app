//! Plays the recorded capture as if it were the scale (SCL-5, `POURX_FAKE_SCALE=1`).
//! See `docs/modules/scale.md`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::mpsc;

use crate::protocol::{Char, RecipeId};
use crate::scale::{LinkEvent, ScaleLink};

/// The capture recorded from the owner's scale on 2026-11-25.
pub const CAPTURE: &str = include_str!("../tests/fixtures/capture.txt");

/// A complete Balanced light-guide brew recorded on 2026-11-26.
pub const CAPTURE_LGM: &str = include_str!("../tests/fixtures/capture-lgm.txt");

/// Pause between the end of the capture and the start of the next loop.
const LOOP_GAP: Duration = Duration::from_secs(3);

/// Parses capture lines like `  57.65 c3 ff 00 ff ff ff 01 00 00` into (offset from the first
/// `c3` line, payload). Other lines (`READY`, `DISCONNECTED`, `c1`) are skipped.
pub fn parse_capture(text: &str) -> Vec<(Duration, Vec<u8>)> {
    let mut out = Vec::new();
    let mut first: Option<u64> = None;
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let (Some(time), Some("c3")) = (parts.next(), parts.next()) else {
            continue;
        };
        let Ok(secs) = time.parse::<f64>() else {
            continue;
        };
        let Ok(bytes) = parts
            .map(|h| u8::from_str_radix(h, 16))
            .collect::<Result<Vec<u8>, _>>()
        else {
            continue;
        };
        let ms = (secs * 1000.0).round() as u64;
        let base = *first.get_or_insert(ms);
        out.push((Duration::from_millis(ms - base), bytes));
    }
    out
}

/// A test double that answers writes like the real scale (RCP-7): it keeps four slot ids and
/// stores an uploaded recipe only when the count packet and every stage packet arrived.
pub struct FakeScale {
    slots: [RecipeId; 4],
    selected: Option<u8>,
    pending: Option<RecipeId>,
    expected_stages: Option<usize>,
    stages_seen: usize,
    writes: usize,
    /// The write with this 0-based number gets status `07`.
    pub fail_at: Option<usize>,
    /// The write with this 0-based number gets no reply.
    pub silent_at: Option<usize>,
}

impl FakeScale {
    /// Slot 0 is all zeros; slots 1-3 start with `02`, `01`, `03` and are otherwise zero.
    pub fn factory() -> Self {
        let mut slots = [[0u8; 16]; 4];
        slots[1][0] = 0x02;
        slots[2][0] = 0x01;
        slots[3][0] = 0x03;
        Self {
            slots,
            selected: None,
            pending: None,
            expected_stages: None,
            stages_seen: 0,
            writes: 0,
            fail_at: None,
            silent_at: None,
        }
    }

    fn reset_pending(&mut self) {
        self.pending = None;
        self.expected_stages = None;
        self.stages_seen = 0;
    }

    /// Handles one write and returns the notification the scale would send, or `None` for none.
    pub fn answer(&mut self, char: Char, bytes: &[u8]) -> Option<Vec<u8>> {
        let n = self.writes;
        self.writes += 1;
        // A failed command (status 07) changes nothing on the scale.
        let apply = self.fail_at != Some(n);
        let mut status = 0x00;
        let mut tail: Vec<u8> = Vec::new();
        let head = match (char, bytes) {
            (Char::Ctl, [cmd, rest @ ..]) => {
                match (cmd, rest) {
                    (0x06, _) if apply => self.reset_pending(),
                    (0x01, [0x00, s]) if apply => {
                        self.reset_pending();
                        self.selected = Some(*s);
                    }
                    (0x07, [0x00, s, ..]) => {
                        if let Some(id) = self.slots.get(usize::from(*s)) {
                            tail.extend_from_slice(id);
                        }
                    }
                    (0x08, _) => {
                        let complete = self.expected_stages == Some(self.stages_seen);
                        match (self.pending, self.selected, complete) {
                            (Some(id), Some(s), true) if apply && usize::from(s) < 4 => {
                                self.slots[usize::from(s)] = id;
                            }
                            _ => status = 0x07,
                        }
                    }
                    _ => {}
                }
                [0x60, *cmd]
            }
            (Char::Pkg, _) => {
                match bytes {
                    _ if !apply => {}
                    [0x00, 0x00, 0x10, id @ ..] => self.pending = id.try_into().ok(),
                    [0x00, 0x01, 0x01, count] => self.expected_stages = Some(usize::from(*count)),
                    [0x01, ..] => self.stages_seen += 1,
                    _ => {}
                }
                tail.extend(bytes.iter().take(3));
                [0x60, 0x02]
            }
            _ => return None,
        };
        if self.silent_at == Some(n) {
            return None;
        }
        if !apply {
            status = 0x07;
        }
        let mut reply = head.to_vec();
        reply.push(status);
        reply.extend(tail);
        Some(reply)
    }
}

/// A `ScaleLink` that replays a capture at its recorded timing, looping forever, and answers
/// writes with a `FakeScale` (so uploads work with `POURX_FAKE_SCALE`).
#[derive(Clone)]
pub struct ReplayLink {
    entries: Arc<Vec<(Duration, Vec<u8>)>>,
    scale: Arc<Mutex<FakeScale>>,
    /// The current session's event sender; replies go here.
    tx: Arc<Mutex<Option<mpsc::Sender<LinkEvent>>>>,
}

impl ReplayLink {
    pub fn from_capture(text: &str) -> Self {
        Self {
            entries: Arc::new(parse_capture(text)),
            scale: Arc::new(Mutex::new(FakeScale::factory())),
            tx: Arc::default(),
        }
    }

    /// Replays the bundled plain-mode capture.
    pub fn bundled() -> Self {
        Self::from_capture(CAPTURE)
    }

    /// Replays the complete Balanced light-guide brew (LG-8).
    pub fn lgm() -> Self {
        Self::from_capture(CAPTURE_LGM)
    }
}

impl ScaleLink for ReplayLink {
    async fn find(&self, _timeout: Duration) -> Result<Option<String>, String> {
        Ok(Some("replay".into()))
    }

    async fn connect(&self, _address: &str, tx: mpsc::Sender<LinkEvent>) -> Result<(), String> {
        let entries = Arc::clone(&self.entries);
        if entries.is_empty() {
            return Err("capture is empty".into());
        }
        *self.tx.lock().unwrap_or_else(|p| p.into_inner()) = Some(tx.clone());
        tokio::spawn(async move {
            loop {
                let start = tokio::time::Instant::now();
                for (offset, bytes) in entries.iter() {
                    tokio::time::sleep_until(start + *offset).await;
                    if tx.send(LinkEvent::Data(bytes.clone())).await.is_err() {
                        return;
                    }
                }
                tokio::time::sleep(LOOP_GAP).await;
            }
        });
        Ok(())
    }

    async fn write(&self, _address: &str, char: Char, bytes: &[u8]) -> Result<(), String> {
        let tx = self
            .tx
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
            .ok_or("not connected")?;
        let reply = self
            .scale
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .answer(char, bytes);
        if let Some(reply) = reply {
            // Sent from a task: the supervisor reads its events only after this write returns.
            tokio::spawn(async move {
                let _ = tx.send(LinkEvent::Reply(reply)).await;
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{
        Char, RecipeId, Stage, StageKind, encode_read_slot, encode_upload, id_from_hex,
        parse_slot_id,
    };

    fn upload_packets() -> (RecipeId, Vec<crate::protocol::Packet>) {
        let id = id_from_hex("95d62a0ffa59498383a183fc027a76a9").unwrap();
        let st = |kind, t, w| Stage {
            kind,
            time_s: t,
            weight_g: w,
        };
        let stages = [
            st(StageKind::Start, 0.0, 0.0),
            st(StageKind::Pour, 10.0, 30.0),
            st(StageKind::Wait, 20.0, 30.0),
            st(StageKind::Pour, 35.0, 60.0),
        ];
        (id, encode_upload(1, &id, &stages).unwrap())
    }

    fn read_slot(f: &mut FakeScale, slot: u8) -> Option<RecipeId> {
        let p = encode_read_slot(slot).unwrap();
        parse_slot_id(&f.answer(p.char, &p.bytes).unwrap())
    }

    #[test]
    fn rcp_7_fake_factory_ids() {
        let mut f = FakeScale::factory();
        assert_eq!(read_slot(&mut f, 0), Some([0; 16]));
        let mut want = [0u8; 16];
        for (slot, first) in [(1, 0x02), (2, 0x01), (3, 0x03)] {
            want[0] = first;
            assert_eq!(read_slot(&mut f, slot), Some(want));
        }
    }

    #[test]
    fn rcp_7_fake_stores_full_upload() {
        let (id, packets) = upload_packets();
        let mut f = FakeScale::factory();
        for p in &packets {
            let reply = f.answer(p.char, &p.bytes).unwrap();
            assert!(reply.starts_with(&p.expect), "{:02x?}", p.bytes);
        }
        assert_eq!(read_slot(&mut f, 1), Some(id));
    }

    #[test]
    fn rcp_7_fake_rejects_upload_without_count() {
        let (_, packets) = upload_packets();
        let mut f = FakeScale::factory();
        for p in packets.iter().filter(|p| !p.bytes.starts_with(&[0, 1, 1])) {
            let reply = f.answer(p.char, &p.bytes).unwrap();
            if p.bytes == [0x08, 0x00] {
                assert_eq!(reply, vec![0x60, 0x08, 0x07]);
            }
        }
        let mut want = [0u8; 16];
        want[0] = 0x02;
        assert_eq!(read_slot(&mut f, 1), Some(want));
    }

    #[test]
    fn rcp_7_fake_fail_and_silent_at() {
        let mut f = FakeScale::factory();
        f.fail_at = Some(1);
        f.silent_at = Some(2);
        assert_eq!(f.answer(Char::Ctl, &[0x06]), Some(vec![0x60, 0x06, 0x00]));
        assert_eq!(f.answer(Char::Ctl, &[0x06]), Some(vec![0x60, 0x06, 0x07]));
        assert_eq!(f.answer(Char::Ctl, &[0x06]), None);
    }

    #[tokio::test(start_paused = true)]
    async fn rcp_7_replay_answers_writes() {
        let link = ReplayLink::from_capture(SAMPLE);
        let (tx, mut rx) = mpsc::channel(8);
        link.connect("replay", tx).await.unwrap();
        let p = encode_read_slot(2).unwrap();
        link.write("replay", p.char, &p.bytes).await.unwrap();
        let reply = loop {
            match rx.recv().await.unwrap() {
                LinkEvent::Reply(r) => break r,
                LinkEvent::Data(_) => {}
                LinkEvent::Disconnected => panic!("replay never disconnects"),
            }
        };
        let mut want = [0u8; 16];
        want[0] = 0x01;
        assert_eq!(parse_slot_id(&reply), Some(want));
    }

    #[test]
    fn rcp_7_fake_failed_command_stores_nothing() {
        // The count packet (write 4) fails, so the scale never learns the stage count and the
        // commit must be refused even though every other packet arrived.
        let (_, packets) = upload_packets();
        let mut f = FakeScale::factory();
        f.fail_at = Some(4);
        for p in &packets {
            f.answer(p.char, &p.bytes).unwrap();
        }
        let mut want = [0u8; 16];
        want[0] = 0x02;
        assert_eq!(read_slot(&mut f, 1), Some(want));
    }
    use tokio::time::Instant;

    const SAMPLE: &str = "   4.81 c3 ff 00 ff ff ff 00 00 00
   4.81 READY
  57.65 c3 ff 00 ff ff ff 01 00 00
  57.84 c3 ff 00 ff ff ff 1c 07 00
 110.30 DISCONNECTED
";

    #[test]
    fn lg_8_lgm_capture_parses() {
        let link = ReplayLink::lgm();
        assert!(link.entries.len() > 500);
        assert_eq!(link.entries[0].1[0], 0x00);
        assert!(link.entries.iter().any(|(_, b)| b[0] == 0x34));
    }

    #[test]
    fn scl_5_parses_capture() {
        let entries = parse_capture(SAMPLE);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].0, Duration::ZERO);
        assert_eq!(entries[1].0, Duration::from_millis(52_840));
        assert_eq!(entries[2].0, Duration::from_millis(53_030));
        assert_eq!(
            entries[2].1,
            vec![0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00]
        );
    }

    #[test]
    fn scl_5_parses_bundled_capture() {
        let entries = parse_capture(CAPTURE);
        assert!(entries.len() > 100);
        assert!(entries.iter().all(|(_, b)| b.len() == 8));
        assert!(entries.windows(2).all(|w| w[0].0 <= w[1].0));
    }

    #[tokio::test(start_paused = true)]
    async fn scl_5_replays_in_order() {
        let link = ReplayLink::from_capture(SAMPLE);
        assert_eq!(
            link.find(Duration::from_secs(1)).await,
            Ok(Some("replay".into()))
        );
        let (tx, mut rx) = mpsc::channel(8);
        let start = Instant::now();
        link.connect("replay", tx).await.unwrap();

        let mut got = Vec::new();
        for _ in 0..4 {
            match rx.recv().await.unwrap() {
                LinkEvent::Data(b) => got.push((start.elapsed(), b[5])),
                LinkEvent::Reply(_) => panic!("nothing was written"),
                LinkEvent::Disconnected => panic!("replay never disconnects"),
            }
        }
        // First pass in order, at the recorded spacing...
        assert_eq!(got[0].1, 0x00);
        assert_eq!(got[1].1, 0x01);
        assert_eq!(got[2].1, 0x1c);
        assert_eq!(got[2].0 - got[1].0, Duration::from_millis(190));
        // ...then it loops back to the start.
        assert_eq!(got[3].1, 0x00);
        assert!(got[3].0 > got[2].0);
    }
}
