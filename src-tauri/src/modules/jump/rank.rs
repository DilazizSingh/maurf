//! Orders the jump palette's candidates: tabs, spaces, worktrees, folders and
//! agent sessions. Uses the matcher Quick Open uses, so both rank alike.

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub key: String,
    /// What the row is called: a tab's title, a space's or folder's name.
    pub title: String,
    /// Where it is: path, space, repository, branch, host. A match only here
    /// ranks below a match in the title.
    #[serde(default)]
    pub detail: String,
    /// Higher first: the order with an empty query, and the tie-break for
    /// equal matches (attention, then recency).
    #[serde(default)]
    pub weight: f64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ranked {
    pub key: String,
    /// Character positions in `title` the query matched, ascending.
    pub title_indices: Vec<u32>,
}

/// Title matches first, then matches that need the detail (a query naming
/// both the repository and the tab), each by match score, then weight, then
/// input order. An empty query keeps every candidate, by weight.
pub fn rank(query: &str, candidates: &[Candidate]) -> Vec<Ranked> {
    let query = query.trim();
    let by_weight = |a: &Candidate, b: &Candidate| b.weight.total_cmp(&a.weight);
    if query.is_empty() {
        let mut order: Vec<&Candidate> = candidates.iter().collect();
        order.sort_by(|a, b| by_weight(a, b)); // stable: ties keep input order
        return order
            .into_iter()
            .map(|c| Ranked { key: c.key.clone(), title_indices: Vec::new() })
            .collect();
    }

    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut titles = Matcher::new(Config::DEFAULT);
    let mut paths = Matcher::new(Config::DEFAULT.match_paths());
    let mut buf = Vec::new();
    // (title matched, score, candidate)
    let mut hits: Vec<(bool, u32, &Candidate)> = Vec::new();
    for candidate in candidates {
        if let Some(score) = pattern.score(Utf32Str::new(&candidate.title, &mut buf), &mut titles) {
            hits.push((true, score, candidate));
            continue;
        }
        let both = format!("{} {}", candidate.title, candidate.detail);
        if let Some(score) = pattern.score(Utf32Str::new(&both, &mut buf), &mut paths) {
            hits.push((false, score, candidate));
        }
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)).then_with(|| by_weight(a.2, b.2)));

    let mut indices = Vec::new();
    hits.into_iter()
        .map(|(in_title, _, candidate)| {
            indices.clear();
            if in_title {
                pattern.indices(Utf32Str::new(&candidate.title, &mut buf), &mut titles, &mut indices);
                indices.sort_unstable();
                indices.dedup();
            }
            Ranked { key: candidate.key.clone(), title_indices: indices.clone() }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(key: &str, title: &str, detail: &str, weight: f64) -> Candidate {
        Candidate { key: key.into(), title: title.into(), detail: detail.into(), weight }
    }

    fn keys(ranked: &[Ranked]) -> Vec<&str> {
        ranked.iter().map(|r| r.key.as_str()).collect()
    }

    #[test]
    fn empty_query_orders_by_weight_and_keeps_ties_in_order() {
        let all = [c("a", "a", "", 1.0), c("b", "b", "", 5.0), c("c", "c", "", 1.0)];
        assert_eq!(keys(&rank("  ", &all)), ["b", "a", "c"]);
    }

    #[test]
    fn a_title_match_beats_a_match_only_in_the_location() {
        let all = [
            c("loc", "zsh", "~/code/server", 100.0),
            c("title", "server.rs", "~/code/client", 0.0),
        ];
        assert_eq!(keys(&rank("server", &all)), ["title", "loc"]);
    }

    #[test]
    fn words_can_match_across_title_and_location() {
        let all = [
            c("hit", "zsh", "maurf · feature/jump", 0.0),
            c("miss", "zsh", "website · main", 0.0),
        ];
        let ranked = rank("maurf zsh", &all);
        assert_eq!(keys(&ranked), ["hit"]);
        assert!(ranked[0].title_indices.is_empty(), "the title alone did not match");
    }

    #[test]
    fn equal_matches_prefer_the_heavier_candidate() {
        let all = [c("old", "notes.md", "", 1.0), c("recent", "notes.md", "", 9.0)];
        assert_eq!(keys(&rank("notes", &all)), ["recent", "old"]);
    }

    #[test]
    fn title_indices_mark_the_matched_characters() {
        let ranked = rank("srv", &[c("a", "server", "", 0.0)]);
        // The best alignment: "s", then the adjacent "rv".
        assert_eq!(ranked[0].title_indices, [0, 2, 3]);
    }

    #[test]
    fn smart_case_and_no_match() {
        let all = [c("a", "Readme", "", 0.0)];
        assert_eq!(rank("readme", &all).len(), 1);
        assert!(rank("README", &all).is_empty());
        assert!(rank("zzz", &all).is_empty());
    }
}
