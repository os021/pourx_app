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

/// One decoded notification.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/")]
pub struct Reading {
    /// Gross weight on the scale, in grams, 0.1 g resolution. Negative after a tare when
    /// something is lifted off.
    pub weight_g: f64,
    pub trend: Trend,
    /// True while the scale is in smart mode (round button, glowing ring).
    pub smart_mode: bool,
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
    let trend = match b[1] {
        0x00 => Trend::Steady,
        0x10 => Trend::Rising,
        0x20 => Trend::Falling,
        _ => Trend::Unknown,
    };
    Ok(Reading {
        weight_g: f64::from(tenths) / 10.0,
        trend,
        smart_mode: b[0] == 0x00,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(weight_g: f64, trend: Trend, smart_mode: bool) -> Reading {
        Reading {
            weight_g,
            trend,
            smart_mode,
        }
    }

    #[test]
    fn pro_1_decodes_plain_mode() {
        let b = [0xff, 0x00, 0xff, 0xff, 0xff, 0x1c, 0x07, 0x00];
        assert_eq!(decode(&b), Ok(r(182.0, Trend::Steady, false)));
    }

    #[test]
    fn pro_1_decodes_smart_mode_rising() {
        let b = [0x00, 0x10, 0x00, 0x00, 0x00, 0x13, 0x0b, 0x00];
        assert_eq!(decode(&b), Ok(r(283.5, Trend::Rising, true)));
    }

    #[test]
    fn pro_2_negative_weight() {
        let b = [0x00, 0x20, 0x00, 0x00, 0x00, 0xe5, 0xfa, 0xff];
        assert_eq!(decode(&b), Ok(r(-130.7, Trend::Falling, true)));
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
        assert_eq!(decode(&b), Ok(r(-0.9, Trend::Unknown, true)));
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
