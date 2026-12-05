//! `what_if(review, later)` must equal answering the review for real and then
//! predicting `later`, bit for bit, and must leave the runtime unchanged.

use rcfc_rwkv::{ReviewInput, Runtime};
use serde_json::Value;

const MODEL: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../models/RWKV_trained_on_101_4999.safetensors"
);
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

fn later(r: &ReviewInput, days: f64) -> ReviewInput {
    ReviewInput {
        day_offset: r.day_offset + days,
        elapsed_days: days,
        elapsed_seconds: days * 86_400.0,
        rating: None,
        duration: None,
        state: None,
        ..r.clone()
    }
}

#[test]
fn what_if_equals_answering_then_predicting() {
    let weights = std::fs::read(MODEL).unwrap();
    let rs = reviews();
    let k = rs.len() * 2 / 3;
    let mut rt = Runtime::new(&weights).unwrap();
    for r in &rs[..k] {
        rt.apply(r).unwrap();
    }
    // The next real review, and the same with each other rating.
    for rating in 1..=4 {
        let review = ReviewInput { rating: Some(rating), ..rs[k].clone() };
        let q = later(&review, 3.0);
        let before = rt.predict(std::slice::from_ref(&q));
        let guess = rt.what_if(&review, &q).unwrap();
        assert_eq!(rt.predict(std::slice::from_ref(&q)), before, "what_if changed the runtime");

        let mut real = Runtime::new(&weights).unwrap();
        for r in &rs[..k] {
            real.apply(r).unwrap();
        }
        real.apply(&review).unwrap();
        assert_eq!(guess, real.predict(&[q])[0], "rating {rating}");
    }
}

#[test]
fn what_if_refuses_another_card() {
    let weights = std::fs::read(MODEL).unwrap();
    let rs = reviews();
    let rt = Runtime::new(&weights).unwrap();
    let other = ReviewInput { card_id: rs[0].card_id + 1, ..later(&rs[0], 1.0) };
    assert!(rt.what_if(&rs[0], &other).is_err());
}
