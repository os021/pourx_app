//! Decodes the PourX Oura notification on characteristic `ae810003`, and encodes recipe
//! uploads and slot reads for the write characteristics.
//! See `docs/modules/protocol.md`.

use serde::{Deserialize, Serialize};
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

/// A recipe's 16-byte identity (RCP-5).
pub type RecipeId = [u8; 16];

/// What a stage does (the byte after `08` in a stage packet).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/")]
pub enum StageKind {
    Start,
    Pour,
    Wait,
    Stir,
}

/// One stage of a recipe as the scale stores it: cumulative time and cumulative weight.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/")]
pub struct Stage {
    pub kind: StageKind,
    pub time_s: f64,
    pub weight_g: f64,
}

/// The two write characteristics: control (`ae810001`) and package (`ae810002`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Char {
    Ctl,
    Pkg,
}

/// One write and the prefix of the reply that means OK.
#[derive(Debug, Clone, PartialEq)]
pub struct Packet {
    pub char: Char,
    pub bytes: Vec<u8>,
    pub expect: Vec<u8>,
}

const MAX_TENTHS: f64 = 16_777_216.0;

fn ctl(bytes: &[u8], expect: &[u8]) -> Packet {
    Packet {
        char: Char::Ctl,
        bytes: bytes.to_vec(),
        expect: expect.to_vec(),
    }
}

fn tenths(x: f64, what: &str) -> Result<[u8; 3], String> {
    if !x.is_finite() || x < 0.0 {
        return Err(format!("{what} must be a non-negative number, got {x}"));
    }
    let t = (x * 10.0).round();
    if t >= MAX_TENTHS {
        return Err(format!("{what} {x} is too large"));
    }
    let b = (t as u32).to_le_bytes();
    Ok([b[0], b[1], b[2]])
}

/// Encodes a recipe upload into slot 0-3 (RCP-6): the packets to write, in order.
pub fn encode_upload(slot: u8, id: &RecipeId, stages: &[Stage]) -> Result<Vec<Packet>, String> {
    if slot > 3 {
        return Err(format!("slot must be 0-3, got {slot}"));
    }
    if !(2..=16).contains(&stages.len()) {
        return Err(format!("need 2-16 stages, got {}", stages.len()));
    }
    let mut stage_packets = Vec::with_capacity(stages.len());
    let mut prev: Option<&Stage> = None;
    for (i, st) in stages.iter().enumerate() {
        if (i == 0) != (st.kind == StageKind::Start) {
            return Err("only the first stage may (and must) be a start stage".into());
        }
        let time = tenths(st.time_s, "time")?;
        let weight = tenths(st.weight_g, "weight")?;
        if let Some(p) = prev
            && (st.time_s < p.time_s || st.weight_g < p.weight_g)
        {
            return Err(format!("stage {i} goes back in time or weight"));
        }
        prev = Some(st);
        let mut b = vec![0x01, i as u8, 0x08, st.kind as u8, 0x00];
        b.extend_from_slice(&time);
        b.extend_from_slice(&weight);
        stage_packets.push(Packet {
            char: Char::Pkg,
            bytes: b,
            expect: vec![0x60, 0x02, 0x00, 0x01, i as u8, 0x08],
        });
    }
    let mut header = vec![0x00, 0x00, 0x10];
    header.extend_from_slice(id);
    let mut out = vec![
        ctl(&[0x0e, 0x32], &[0x60, 0x0e, 0x00]),
        ctl(&[0x06], &[0x60, 0x06, 0x00]),
        ctl(&[0x01, 0x00, slot], &[0x60, 0x01, 0x00]),
        Packet {
            char: Char::Pkg,
            bytes: header,
            expect: vec![0x60, 0x02, 0x00, 0x00, 0x00, 0x10],
        },
        Packet {
            char: Char::Pkg,
            bytes: vec![0x00, 0x01, 0x01, stages.len() as u8],
            expect: vec![0x60, 0x02, 0x00, 0x00, 0x01, 0x01],
        },
    ];
    out.extend(stage_packets);
    out.push(ctl(&[0x0e, 0xc8], &[0x60, 0x0e, 0x00]));
    out.push(ctl(&[0x08, 0x00], &[0x60, 0x08, 0x00]));
    out.push(ctl(
        &[0x0f, 0x01, 0x02, 0x00, 0x00, 0x04, 0x04],
        &[0x60, 0x0f, 0x00],
    ));
    Ok(out)
}

/// The command that reads the id stored in slot 0-3 (RCP-10).
pub fn encode_read_slot(slot: u8) -> Result<Packet, String> {
    if slot > 3 {
        return Err(format!("slot must be 0-3, got {slot}"));
    }
    Ok(ctl(&[0x07, 0x00, slot, 0x00, 0x00], &[0x60, 0x07, 0x00]))
}

/// Parses a slot-read reply: `60 07 00` and the 16-byte id.
pub fn parse_slot_id(reply: &[u8]) -> Option<RecipeId> {
    reply.strip_prefix(&[0x60, 0x07, 0x00])?.try_into().ok()
}

/// The write allow-list (RCP-11): true only for the bytes this module can produce.
pub fn is_allowed(char: Char, bytes: &[u8]) -> bool {
    match (char, bytes) {
        (Char::Ctl, [0x0e, 0x32] | [0x06] | [0x0e, 0xc8] | [0x08, 0x00]) => true,
        (Char::Ctl, [0x0f, 0x01, 0x02, 0x00, 0x00, 0x04, 0x04]) => true,
        (Char::Ctl, [0x01, 0x00, s]) => *s <= 3,
        (Char::Ctl, [0x07, 0x00, s, 0x00, 0x00]) => *s <= 3,
        (Char::Pkg, [0x00, 0x00, 0x10, rest @ ..]) => rest.len() == 16,
        (Char::Pkg, [0x00, 0x01, 0x01, n]) => (2..=16).contains(n),
        (Char::Pkg, [0x01, i, 0x08, kind, 0x00, rest @ ..]) => {
            bytes.len() == 11 && *i <= 15 && *kind <= 3 && rest.len() == 6
        }
        _ => false,
    }
}

/// Lowercase hex of an id (32 characters).
pub fn id_to_hex(id: &RecipeId) -> String {
    id.iter().map(|b| format!("{b:02x}")).collect()
}

/// Parses 32 hex characters (either case) into an id.
pub fn id_from_hex(hex: &str) -> Result<RecipeId, String> {
    if hex.len() != 32 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("id must be 32 hex characters".to_string());
    }
    let mut id = [0u8; 16];
    for (i, byte) in id.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)
            .map_err(|_| "id contains a non-hex character".to_string())?;
    }
    Ok(id)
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

    const ID: RecipeId = [
        0x95, 0xd6, 0x2a, 0x0f, 0xfa, 0x59, 0x49, 0x83, 0x83, 0xa1, 0x83, 0xfc, 0x02, 0x7a, 0x76,
        0xa9,
    ];

    fn st(kind: StageKind, time_s: f64, weight_g: f64) -> Stage {
        Stage {
            kind,
            time_s,
            weight_g,
        }
    }

    fn sample() -> Vec<Stage> {
        vec![
            st(StageKind::Start, 0.0, 0.0),
            st(StageKind::Pour, 10.0, 30.0),
            st(StageKind::Wait, 20.0, 30.0),
            st(StageKind::Pour, 35.0, 60.0),
        ]
    }

    fn pk(char: Char, bytes: &[u8], expect: &[u8]) -> Packet {
        Packet {
            char,
            bytes: bytes.to_vec(),
            expect: expect.to_vec(),
        }
    }

    #[test]
    fn rcp_6_encodes_verified_upload() {
        let ok = [0x60, 0x0e, 0x00];
        let expected = vec![
            pk(Char::Ctl, &[0x0e, 0x32], &ok),
            pk(Char::Ctl, &[0x06], &[0x60, 0x06, 0x00]),
            pk(Char::Ctl, &[0x01, 0x00, 0x01], &[0x60, 0x01, 0x00]),
            pk(
                Char::Pkg,
                &[
                    0x00, 0x00, 0x10, 0x95, 0xd6, 0x2a, 0x0f, 0xfa, 0x59, 0x49, 0x83, 0x83, 0xa1,
                    0x83, 0xfc, 0x02, 0x7a, 0x76, 0xa9,
                ],
                &[0x60, 0x02, 0x00, 0x00, 0x00, 0x10],
            ),
            pk(
                Char::Pkg,
                &[0x00, 0x01, 0x01, 0x04],
                &[0x60, 0x02, 0x00, 0x00, 0x01, 0x01],
            ),
            pk(
                Char::Pkg,
                &[
                    0x01, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                ],
                &[0x60, 0x02, 0x00, 0x01, 0x00, 0x08],
            ),
            pk(
                Char::Pkg,
                &[
                    0x01, 0x01, 0x08, 0x01, 0x00, 0x64, 0x00, 0x00, 0x2c, 0x01, 0x00,
                ],
                &[0x60, 0x02, 0x00, 0x01, 0x01, 0x08],
            ),
            pk(
                Char::Pkg,
                &[
                    0x01, 0x02, 0x08, 0x02, 0x00, 0xc8, 0x00, 0x00, 0x2c, 0x01, 0x00,
                ],
                &[0x60, 0x02, 0x00, 0x01, 0x02, 0x08],
            ),
            pk(
                Char::Pkg,
                &[
                    0x01, 0x03, 0x08, 0x01, 0x00, 0x5e, 0x01, 0x00, 0x58, 0x02, 0x00,
                ],
                &[0x60, 0x02, 0x00, 0x01, 0x03, 0x08],
            ),
            pk(Char::Ctl, &[0x0e, 0xc8], &ok),
            pk(Char::Ctl, &[0x08, 0x00], &[0x60, 0x08, 0x00]),
            pk(
                Char::Ctl,
                &[0x0f, 0x01, 0x02, 0x00, 0x00, 0x04, 0x04],
                &[0x60, 0x0f, 0x00],
            ),
        ];
        assert_eq!(encode_upload(1, &ID, &sample()), Ok(expected));
    }

    #[test]
    fn rcp_6_refuses_bad_input() {
        let s = sample;
        assert!(encode_upload(4, &ID, &s()).is_err());
        assert!(encode_upload(0, &ID, &s()[..1]).is_err());
        let many: Vec<Stage> = (0..17)
            .map(|i| {
                st(
                    if i == 0 {
                        StageKind::Start
                    } else {
                        StageKind::Pour
                    },
                    f64::from(i),
                    f64::from(i),
                )
            })
            .collect();
        assert!(encode_upload(0, &ID, &many).is_err());
        assert!(encode_upload(0, &ID, &many[..16]).is_ok());
        let mut v = s();
        v[0].kind = StageKind::Pour;
        assert!(encode_upload(0, &ID, &v).is_err());
        let mut v = s();
        v[3].time_s = 5.0;
        assert!(encode_upload(0, &ID, &v).is_err());
        let mut v = s();
        v[3].weight_g = 10.0;
        assert!(encode_upload(0, &ID, &v).is_err());
        let mut v = s();
        v[3].time_s = 1_677_721.6;
        assert!(encode_upload(0, &ID, &v).is_err());
        let mut v = s();
        v[1].weight_g = -1.0;
        assert!(encode_upload(0, &ID, &v).is_err());
        let mut v = s();
        v[2].kind = StageKind::Start;
        assert!(encode_upload(0, &ID, &v).is_err());
    }

    #[test]
    fn rcp_6_rounds_tenths() {
        let v = vec![
            st(StageKind::Start, 0.0, 0.0),
            st(StageKind::Pour, 12.34, 0.05),
        ];
        let p = encode_upload(0, &ID, &v).unwrap();
        assert_eq!(p[6].bytes[5..], [0x7b, 0x00, 0x00, 0x01, 0x00, 0x00]);
    }

    #[test]
    fn rcp_10_read_slot() {
        assert_eq!(
            encode_read_slot(3),
            Ok(pk(
                Char::Ctl,
                &[0x07, 0x00, 0x03, 0x00, 0x00],
                &[0x60, 0x07, 0x00]
            ))
        );
        assert!(encode_read_slot(4).is_err());
        let mut reply = vec![0x60, 0x07, 0x00];
        reply.extend_from_slice(&ID);
        assert_eq!(parse_slot_id(&reply), Some(ID));
        reply[2] = 0x07;
        assert_eq!(parse_slot_id(&reply), None);
        assert_eq!(
            parse_slot_id(&[0x60, 0x07, 0x00, 1, 2, 3, 4, 5, 6, 7]),
            None
        );
    }

    #[test]
    fn rcp_11_everything_produced_is_allowed() {
        let kinds = [
            StageKind::Pour,
            StageKind::Wait,
            StageKind::Stir,
            StageKind::Pour,
        ];
        for slot in 0..=3 {
            let p = encode_read_slot(slot).unwrap();
            assert!(is_allowed(p.char, &p.bytes));
            for n in [2usize, 4, 16] {
                let stages: Vec<Stage> = (0..n)
                    .map(|i| {
                        let kind = if i == 0 {
                            StageKind::Start
                        } else {
                            kinds[i % kinds.len()]
                        };
                        st(kind, i as f64, i as f64)
                    })
                    .collect();
                for p in encode_upload(slot, &ID, &stages).unwrap() {
                    assert!(is_allowed(p.char, &p.bytes), "{:02x?}", p.bytes);
                }
            }
        }
    }

    #[test]
    fn rcp_11_rejects_other_bytes() {
        let bad_ctl: [&[u8]; 4] = [
            &[0x0c, 0x06, 0x03, 0xff],
            &[
                0x0f, 0x01, 0x04, 0x01, 0x01, 0x01, 0x00, 0x01, 0x00, 0x00, 0x01, 0x03, 0x01,
            ],
            &[0x07, 0x00, 0x04, 0x00, 0x00],
            &[],
        ];
        for b in bad_ctl {
            assert!(!is_allowed(Char::Ctl, b), "{b:02x?}");
        }
        let mut t4 = vec![0x01, 0x00, 0x08, 0x04, 0x00];
        t4.extend_from_slice(&[0; 6]);
        assert!(!is_allowed(Char::Pkg, &t4));
        let mut short = vec![0x00, 0x00, 0x10];
        short.extend_from_slice(&[0; 15]);
        assert!(!is_allowed(Char::Pkg, &short));
        assert!(!is_allowed(Char::Pkg, &[]));
        assert!(!is_allowed(Char::Pkg, &[0x00, 0x01, 0x01, 0x01]));
        assert!(!is_allowed(Char::Pkg, &[0x00, 0x01, 0x01, 0x11]));
        // Right bytes, wrong characteristic.
        assert!(!is_allowed(Char::Pkg, &[0x0e, 0x32]));
        assert!(!is_allowed(Char::Ctl, &[0x00, 0x01, 0x01, 0x04]));
        let mut ok = vec![0x01, 0x00, 0x08, 0x03, 0x00];
        ok.extend_from_slice(&[0; 6]);
        assert!(is_allowed(Char::Pkg, &ok));
        assert!(!is_allowed(Char::Ctl, &ok));
    }

    #[test]
    fn rcp_5_hex_roundtrip() {
        let hex = id_to_hex(&ID);
        assert_eq!(hex, "95d62a0ffa59498383a183fc027a76a9");
        assert_eq!(id_from_hex(&hex), Ok(ID));
        assert_eq!(id_from_hex(&hex.to_uppercase()), Ok(ID));
        assert!(id_from_hex(&hex[..31]).is_err());
        assert!(id_from_hex(&"zz".repeat(16)).is_err());
        assert!(id_from_hex("").is_err());
        assert!(id_from_hex(&"+1".repeat(16)).is_err());
        assert!(id_from_hex(&"-1".repeat(16)).is_err());
    }
}
