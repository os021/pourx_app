//! Decodes the PourX Oura notification on characteristic `ae810003`.
//! See `docs/modules/protocol.md`.

use serde::Serialize;
use ts_rs::TS;

/// Length of every notification on `ae810003`.
pub const PAYLOAD_LEN: usize = 8;

/// Byte 1: which way the weight is moving.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/")]
pub enum Trend {
    Steady,
    Rising,
    Falling,
    Unknown,
}

/// Light-guide step (low nibble of byte 0).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/")]
pub enum GuideStep {
    /// White: waiting for the first pour.
    Ready,
    /// Green: pour.
    Pour,
    /// Red: stop and wait.
    Wait,
    /// White: recipe finished; the scale's timer is frozen.
    Done,
    Unknown,
}

/// Pace hint while pouring (low nibble of byte 1).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/")]
pub enum Pace {
    Ok,
    /// Blinking green.
    Faster,
    /// Pulsing green.
    Slower,
    Unknown,
}

/// The scale's light-guide state (LG-1). Present whenever byte 0 is not `ff`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/")]
pub struct Guide {
    /// 0-based stage (high nibble of byte 0).
    pub stage: u8,
    pub step: GuideStep,
    /// The scale's brew timer: starts at the first pour, freezes at done.
    pub timer_ms: u32,
    pub pace: Pace,
}

/// One decoded notification.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/")]
pub struct Reading {
    /// Gross weight on the scale, in grams, 0.1 g resolution. Negative after a tare when
    /// something is lifted off.
    pub weight_g: f64,
    pub trend: Trend,
    /// True while the scale is in smart (light-guide) mode (round button, glowing ring).
    pub smart_mode: bool,
    /// The light-guide state; `None` in plain mode.
    pub guide: Option<Guide>,
}

#[derive(Debug, PartialEq, thiserror::Error)]
pub enum DecodeError {
    #[error("expected 8 bytes, got {0}")]
    Length(usize),
}

/// Decodes one notification (PRO-1..4).
pub fn decode(bytes: &[u8]) -> Result<Reading, DecodeError> {
    let b: &[u8; PAYLOAD_LEN] = bytes
        .try_into()
        .map_err(|_| DecodeError::Length(bytes.len()))?;
    let sign = if b[7] & 0x80 != 0 { 0xff } else { 0x00 };
    let tenths = i32::from_le_bytes([b[5], b[6], b[7], sign]);
    let trend = match b[1] >> 4 {
        0x0 => Trend::Steady,
        0x1 => Trend::Rising,
        0x2 => Trend::Falling,
        _ => Trend::Unknown,
    };
    let guide = (b[0] != 0xff).then(|| Guide {
        stage: b[0] >> 4,
        step: match b[0] & 0x0f {
            0x0 => GuideStep::Ready,
            0x9 => GuideStep::Pour,
            0x2 => GuideStep::Wait,
            0x4 => GuideStep::Done,
            _ => GuideStep::Unknown,
        },
        timer_ms: u32::from_le_bytes([b[2], b[3], b[4], 0]) * 100,
        pace: match b[1] & 0x0f {
            0x0 => Pace::Ok,
            0x1 => Pace::Faster,
            0x2 => Pace::Slower,
            _ => Pace::Unknown,
        },
    });
    Ok(Reading {
        weight_g: f64::from(tenths) / 10.0,
        trend,
        smart_mode: guide.is_some(),
        guide,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The plain-mode fields of a reading, for tests that do not look at the guide.
    type Core = (f64, Trend, bool);

    fn r(weight_g: f64, trend: Trend, smart_mode: bool) -> Core {
        (weight_g, trend, smart_mode)
    }

    fn core(r: Reading) -> Core {
        (r.weight_g, r.trend, r.smart_mode)
    }

    fn guide(bytes: &[u8]) -> Guide {
        decode(bytes).unwrap().guide.expect("light-guide reading")
    }

    #[test]
    fn lg_1_plain_has_no_guide() {
        let b = [0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00];
        assert_eq!(decode(&b).unwrap().guide, None);
    }

    #[test]
    fn lg_1_ready() {
        let g = guide(&[0x00; 8]);
        assert_eq!(
            g,
            Guide {
                stage: 0,
                step: GuideStep::Ready,
                timer_ms: 0,
                pace: Pace::Ok
            }
        );
    }

    #[test]
    fn lg_1_pour_with_hint() {
        let b = [0x19, 0x12, 0x82, 0x01, 0x00, 0x0e, 0x04, 0x00];
        let g = guide(&b);
        assert_eq!(g.stage, 1);
        assert_eq!(g.step, GuideStep::Pour);
        assert_eq!(g.timer_ms, 38_600);
        assert_eq!(g.pace, Pace::Slower);
        assert_eq!(decode(&b).unwrap().trend, Trend::Rising);
    }

    #[test]
    fn lg_1_wait() {
        let g = guide(&[0x12, 0x00, 0x05, 0x00, 0x00, 0xfc, 0x01, 0x00]);
        assert_eq!((g.stage, g.step, g.timer_ms), (1, GuideStep::Wait, 500));
    }

    #[test]
    fn lg_1_done() {
        let g = guide(&[0x34, 0x10, 0x1f, 0x05, 0x00, 0xe5, 0x0b, 0x00]);
        assert_eq!((g.stage, g.step, g.timer_ms), (3, GuideStep::Done, 131_100));
    }

    #[test]
    fn lg_1_blinking() {
        let b = [0x29, 0x01, 0x48, 0x04, 0x00, 0x21, 0x07, 0x00];
        assert_eq!(guide(&b).pace, Pace::Faster);
        assert_eq!(decode(&b).unwrap().trend, Trend::Steady);
    }

    #[test]
    fn lg_1_unknown_step_and_pace() {
        let g = guide(&[0x17, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        assert_eq!((g.step, g.pace), (GuideStep::Unknown, Pace::Unknown));
    }

    #[test]
    fn lg_2_trend_nibble() {
        let b = [0x00, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        assert_eq!(decode(&b).unwrap().trend, Trend::Rising);
        assert_eq!(guide(&b).pace, Pace::Faster);
    }

    #[test]
    fn lg_1_complete_capture() {
        let capture = include_str!("../tests/fixtures/capture-lgm.txt");
        let mut stages: Vec<u8> = Vec::new();
        for line in capture.lines() {
            let Some((_, hex)) = line.split_once(" c3 ") else {
                continue;
            };
            let bytes: Vec<u8> = hex
                .split_whitespace()
                .map(|h| u8::from_str_radix(h, 16).unwrap())
                .collect();
            let reading = decode(&bytes).expect("capture line decodes");
            let b0 = bytes[0];
            assert!(reading.guide.is_some());
            if stages.last() != Some(&b0) {
                stages.push(b0);
            }
        }
        assert_eq!(stages, vec![0x00, 0x09, 0x12, 0x19, 0x22, 0x29, 0x34]);
    }

    #[test]
    fn pro_1_decodes_plain_mode() {
        let b = [0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00];
        assert_eq!(decode(&b).map(core), Ok(r(182.0, Trend::Steady, false)));
    }

    #[test]
    fn pro_1_decodes_smart_mode_rising() {
        let b = [0x00, 0x10, 0x00, 0x00, 0x00, 0x13, 0x0b, 0x00];
        assert_eq!(decode(&b).map(core), Ok(r(283.5, Trend::Rising, true)));
    }

    #[test]
    fn pro_2_negative_weight() {
        let b = [0x00, 0x20, 0x00, 0x00, 0x00, 0xe5, 0xfa, 0xff];
        assert_eq!(decode(&b).map(core), Ok(r(-130.7, Trend::Falling, true)));
    }

    #[test]
    fn pro_3_wrong_length() {
        assert_eq!(decode(&[]), Err(DecodeError::Length(0)));
        assert_eq!(decode(&[0; 7]), Err(DecodeError::Length(7)));
        assert_eq!(decode(&[0; 9]), Err(DecodeError::Length(9)));
    }

    #[test]
    fn pro_4_unknown_trend() {
        let b = [0x00, 0x30, 0x00, 0x00, 0x00, 0xf7, 0xff, 0xff];
        assert_eq!(decode(&b).map(core), Ok(r(-0.9, Trend::Unknown, true)));
    }

    #[test]
    fn pro_1_capture_decodes() {
        let capture = include_str!("../tests/fixtures/capture.txt");
        let weights: Vec<f64> = capture
            .lines()
            .filter_map(|l| l.split_once(" c3 ").map(|(_, hex)| hex))
            .map(|hex| {
                let bytes: Vec<u8> = hex
                    .split_whitespace()
                    .map(|h| u8::from_str_radix(h, 16).unwrap())
                    .collect();
                decode(&bytes).expect("capture line decodes").weight_g
            })
            .collect();
        assert!(weights.len() > 100);
        let max = weights.iter().cloned().fold(f64::MIN, f64::max);
        let min = weights.iter().cloned().fold(f64::MAX, f64::min);
        assert_eq!(max, 283.5);
        assert_eq!(min, -182.8);
    }
}
