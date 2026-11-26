//! Plays the recorded capture as if it were the scale (SCL-5, `POURX_FAKE_SCALE=1`).
//! See `docs/modules/scale.md`.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;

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

/// A `ScaleLink` that replays a capture at its recorded timing, looping forever.
#[derive(Clone)]
pub struct ReplayLink {
    entries: Arc<Vec<(Duration, Vec<u8>)>>,
}

impl ReplayLink {
    pub fn from_capture(text: &str) -> Self {
        Self {
            entries: Arc::new(parse_capture(text)),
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
}

#[cfg(test)]
mod tests {
    use super::*;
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
