//! `undo()` takes back the last live answer: afterwards the runtime predicts,
//! saves and goes on exactly as if the answer had never come, bit for bit.

use rcfc_rwkv::{Kind, ReviewInput, Runtime};
use serde_json::Value;

const MODEL: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../models/RWKV_trained_on_101_4999.safetensors");
const GOLDEN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../golden/v1_101_4999.json");

fn reviews() -> Vec<ReviewInput> {
    let golden: Value = serde_json::from_str(&std::fs::read_to_string(GOLDEN).unwrap()).unwrap();
    golden["reviews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let v = &r["input"];
            ReviewInput {
                card_id: v["card_id"].as_i64().unwrap(),
                note_id: v["note_id"].as_i64(),
                deck_id: v["deck_id"].as_i64(),
                preset_id: v["preset_id"].as_i64(),
                day_offset: v["day_offset"].as_f64().unwrap(),
                elapsed_days: v["elapsed_days"].as_f64().unwrap(),
                elapsed_seconds: v["elapsed_seconds"].as_f64().unwrap(),
                rating: v["rating"].as_i64(),
                duration: v["duration"].as_f64(),
                state: v["state"].as_f64(),
            }
        })
        .collect()
}

fn query(r: &ReviewInput) -> ReviewInput {
    ReviewInput { day_offset: r.day_offset + 2.0, elapsed_days: 2.0, elapsed_seconds: 172_800.0, rating: None, duration: None, state: None, ..r.clone() }
}

#[test]
fn undo_is_as_if_the_answer_never_came() {
    let weights = std::fs::read(MODEL).unwrap();
    let rs = reviews();
    let k = rs.len() * 2 / 3;
    let mut base = Runtime::new(&weights).unwrap();
    for r in &rs[..k] {
        base.apply(r).unwrap();
    }
    let qs: Vec<_> = rs.iter().map(query).collect();

    // A card seen before, and one the answer meets for the first time.
    let seen: std::collections::HashSet<i64> = rs[..k].iter().map(|r| r.card_id).collect();
    let fresh = rs[k..].iter().position(|r| !seen.contains(&r.card_id)).map(|i| k + i);
    for j in [Some(k), fresh].into_iter().flatten() {
        let mut rt = Runtime::new(&weights).unwrap();
        for r in &rs[..k] {
            rt.apply(r).unwrap();
        }
        rt.take_dirty();
        rt.process(&rs[j]).unwrap();
        rt.predict(&qs); // predictions between the answer and its undo change nothing
        assert!(rt.undo());
        assert!(!rt.undo(), "only the last answer");
        assert_eq!(rt.reviews_processed(), base.reviews_processed());
        assert_eq!(rt.features_bytes(), base.features_bytes());
        assert_eq!(rt.predict(&qs), base.predict(&qs));
        assert_eq!(rt.memory_bytes(), base.memory_bytes());
        if Some(j) == fresh {
            // The card's state is gone, and marked so the checkpoint drops its row.
            assert!(rt.state_bytes(Kind::Card, rs[j].card_id).is_none());
            assert!(rt.take_dirty().contains(&(Kind::Card, rs[j].card_id)));
        }
        // Answered again, it goes on exactly as without the undo.
        let mut a = Runtime::new(&weights).unwrap();
        for r in &rs[..k] {
            a.apply(r).unwrap();
        }
        let pa = a.process(&rs[j]).unwrap();
        assert_eq!(rt.process(&rs[j]).unwrap(), pa);
        assert_eq!(rt.predict(&qs), a.predict(&qs));
    }
}

#[test]
fn nothing_to_undo_after_apply() {
    let weights = std::fs::read(MODEL).unwrap();
    let rs = reviews();
    let mut rt = Runtime::new(&weights).unwrap();
    assert!(!rt.undo());
    rt.process(&rs[0]).unwrap();
    rt.apply(&rs[1]).unwrap();
    assert!(!rt.undo());
}
