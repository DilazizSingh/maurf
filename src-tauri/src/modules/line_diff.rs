//! Line diffs without a dependency: unified text for the agent history, and a
//! three-way merge for agent workspaces. The middle of the two files (after
//! the common head and tail are trimmed) is matched with an LCS table; past
//! `MAX_CELLS` it is shown as one replaced block, which is still correct, only
//! less minimal.

const MAX_CELLS: usize = 4_000_000;
const CONTEXT: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Same,
    Del,
    Ins,
}

/// Lines with their endings, so joining them gives the text back exactly.
pub fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// The edit script from `a` to `b`, one op per line.
pub fn ops(a: &[&str], b: &[&str]) -> Vec<Op> {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (ma, mb) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);
    let mut out = vec![Op::Same; head];
    if ma.len().saturating_mul(mb.len()) > MAX_CELLS {
        out.extend(std::iter::repeat_n(Op::Del, ma.len()));
        out.extend(std::iter::repeat_n(Op::Ins, mb.len()));
    } else {
        let (n, m) = (ma.len(), mb.len());
        // lcs[i][j]: longest common subsequence of ma[i..] and mb[j..].
        let mut lcs = vec![0u32; (n + 1) * (m + 1)];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                lcs[i * (m + 1) + j] = if ma[i] == mb[j] {
                    lcs[(i + 1) * (m + 1) + j + 1] + 1
                } else {
                    lcs[(i + 1) * (m + 1) + j].max(lcs[i * (m + 1) + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < n || j < m {
            if i < n && j < m && ma[i] == mb[j] {
                out.push(Op::Same);
                i += 1;
                j += 1;
            } else if i < n && (j == m || lcs[(i + 1) * (m + 1) + j] >= lcs[i * (m + 1) + j + 1]) {
                // Deletions first, so a replaced line reads "-old" then "+new".
                out.push(Op::Del);
                i += 1;
            } else {
                out.push(Op::Ins);
                j += 1;
            }
        }
    }
    out.extend(std::iter::repeat_n(Op::Same, tail));
    out
}

pub struct Unified {
    pub text: String,
    pub added: usize,
    pub removed: usize,
    pub truncated: bool,
}

/// `@@` hunks with three lines of context, at most `max_lines` body lines.
pub fn unified(old: &str, new: &str, max_lines: usize) -> Unified {
    let (a, b) = (lines(old), lines(new));
    let script = ops(&a, &b);
    let added = script.iter().filter(|o| **o == Op::Ins).count();
    let removed = script.iter().filter(|o| **o == Op::Del).count();
    // Position in a and b before each op.
    let mut pos = Vec::with_capacity(script.len());
    let (mut i, mut j) = (0usize, 0usize);
    for op in &script {
        pos.push((i, j));
        match op {
            Op::Same => (i, j) = (i + 1, j + 1),
            Op::Del => i += 1,
            Op::Ins => j += 1,
        }
    }
    let changed: Vec<usize> = (0..script.len()).filter(|&k| script[k] != Op::Same).collect();
    let mut text = String::new();
    let mut body = 0usize;
    let mut truncated = false;
    let mut k = 0;
    while k < changed.len() {
        let start = changed[k].saturating_sub(CONTEXT);
        let mut end = changed[k];
        while k < changed.len() && changed[k] <= end + 2 * CONTEXT + 1 {
            end = changed[k];
            k += 1;
        }
        let end = (end + CONTEXT + 1).min(script.len());
        let (a0, b0) = pos[start];
        let a_len = script[start..end].iter().filter(|o| **o != Op::Ins).count();
        let b_len = script[start..end].iter().filter(|o| **o != Op::Del).count();
        text.push_str(&format!("@@ -{},{} +{},{} @@\n", a0 + 1, a_len, b0 + 1, b_len));
        for idx in start..end {
            if body >= max_lines {
                truncated = true;
                break;
            }
            let (ai, bj) = pos[idx];
            let (sigil, line) = match script[idx] {
                Op::Same => (' ', a[ai]),
                Op::Del => ('-', a[ai]),
                Op::Ins => ('+', b[bj]),
            };
            text.push(sigil);
            text.push_str(line.trim_end_matches(['\n', '\r']));
            text.push('\n');
            body += 1;
        }
        if truncated {
            break;
        }
    }
    Unified { text, added, removed, truncated }
}

/// Changed regions of `base` -> `side`: (base start, base end, replacement).
fn regions<'a>(base: &[&'a str], side: &[&'a str]) -> Vec<(usize, usize, Vec<&'a str>)> {
    let script = ops(base, side);
    let mut out: Vec<(usize, usize, Vec<&'a str>)> = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    let mut open: Option<(usize, usize, Vec<&'a str>)> = None;
    for op in script {
        match op {
            Op::Same => {
                if let Some(r) = open.take() {
                    out.push(r);
                }
                i += 1;
                j += 1;
            }
            Op::Del => {
                open.get_or_insert((i, i, Vec::new())).1 = i + 1;
                i += 1;
            }
            Op::Ins => {
                open.get_or_insert((i, i, Vec::new())).2.push(side[j]);
                j += 1;
            }
        }
    }
    out.extend(open);
    out
}

pub struct Merged {
    pub text: String,
    pub conflicts: usize,
}

/// Three-way line merge. Changes on one side only are taken; overlapping
/// changes that differ become `<<<<<<<` / `=======` / `>>>>>>>` blocks.
pub fn merge3(base: &str, ours: &str, theirs: &str, ours_label: &str, theirs_label: &str) -> Merged {
    let b = lines(base);
    let (o, t) = (lines(ours), lines(theirs));
    let (ro, rt) = (regions(&b, &o), regions(&b, &t));
    let mut text = String::new();
    let mut conflicts = 0;
    let (mut x, mut y, mut at) = (0usize, 0usize, 0usize);
    let push = |text: &mut String, ls: &[&str]| ls.iter().for_each(|l| text.push_str(l));
    let ensure_nl = |text: &mut String| {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
    };
    while x < ro.len() || y < rt.len() {
        // The next change by base position; touching or overlapping ones join.
        let first_ours = y >= rt.len() || (x < ro.len() && ro[x].0 <= rt[y].0);
        let (lo, mut hi) = if first_ours { (ro[x].0, ro[x].1) } else { (rt[y].0, rt[y].1) };
        let (x0, y0) = (x, y);
        // A region joins the group when it overlaps it, or inserts at its start.
        let joins = |r: &(usize, usize, Vec<&str>), hi: usize| r.0 < hi || r.0 == lo;
        loop {
            let before = (x, y);
            while x < ro.len() && joins(&ro[x], hi) {
                hi = hi.max(ro[x].1);
                x += 1;
            }
            while y < rt.len() && joins(&rt[y], hi) {
                hi = hi.max(rt[y].1);
                y += 1;
            }
            if (x, y) == before {
                break;
            }
        }
        push(&mut text, &b[at..lo]);
        // Each side's version of base[lo..hi].
        let side = |rs: &[(usize, usize, Vec<&str>)], src: &[&str]| -> Vec<String> {
            let mut out = Vec::new();
            let mut p = lo;
            for r in rs {
                out.extend(src[p..r.0].iter().map(|s| s.to_string()));
                out.extend(r.2.iter().map(|s| s.to_string()));
                p = r.1;
            }
            out.extend(src[p..hi].iter().map(|s| s.to_string()));
            out
        };
        let (so, st) = (side(&ro[x0..x], &b), side(&rt[y0..y], &b));
        let touched_o = x > x0;
        let touched_t = y > y0;
        if !touched_t || so == st {
            so.iter().for_each(|l| text.push_str(l));
        } else if !touched_o {
            st.iter().for_each(|l| text.push_str(l));
        } else {
            conflicts += 1;
            ensure_nl(&mut text);
            text.push_str(&format!("<<<<<<< {ours_label}\n"));
            so.iter().for_each(|l| text.push_str(l));
            ensure_nl(&mut text);
            text.push_str("=======\n");
            st.iter().for_each(|l| text.push_str(l));
            ensure_nl(&mut text);
            text.push_str(&format!(">>>>>>> {theirs_label}\n"));
        }
        at = hi;
    }
    push(&mut text, &b[at..]);
    Merged { text, conflicts }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unified_marks_changes_with_context() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\n";
        let new = "a\nb\nC\nd\ne\nf\ng\nh\ni\n";
        let u = unified(old, new, 100);
        assert_eq!((u.added, u.removed), (2, 1));
        assert!(u.text.contains("-c\n+C\n"), "{}", u.text);
        assert!(u.text.contains("+i\n"), "{}", u.text);
        assert!(u.text.starts_with("@@ -1,"), "{}", u.text);
        assert!(unified("same\n", "same\n", 10).text.is_empty());
        assert!(unified("", "x\n", 10).text.contains("+x"));
        assert!(unified(&"l\n".repeat(50), &"m\n".repeat(50), 5).truncated);
    }

    #[test]
    fn merge_takes_both_sides_and_marks_overlap() {
        let base = "one\ntwo\nthree\nfour\nfive\n";
        let ours = "ONE\ntwo\nthree\nfour\nfive\n";
        let theirs = "one\ntwo\nthree\nfour\nFIVE\n";
        let m = merge3(base, ours, theirs, "project", "agent");
        assert_eq!(m.conflicts, 0);
        assert_eq!(m.text, "ONE\ntwo\nthree\nfour\nFIVE\n");

        let clash = merge3(base, "one\nTWO\nthree\nfour\nfive\n", "one\n2\nthree\nfour\nfive\n", "project", "agent");
        assert_eq!(clash.conflicts, 1);
        assert!(clash.text.contains("<<<<<<< project\nTWO\n=======\n2\n>>>>>>> agent\n"), "{}", clash.text);

        let same = merge3(base, "one\nX\nthree\nfour\nfive\n", "one\nX\nthree\nfour\nfive\n", "p", "a");
        assert_eq!((same.conflicts, same.text.as_str()), (0, "one\nX\nthree\nfour\nfive\n"));

        let appended = merge3("a\n", "a\nb\n", "a\n", "p", "a");
        assert_eq!(appended.text, "a\nb\n");
        let both_insert = merge3("a\n", "a\nb\n", "a\nc\n", "p", "a");
        assert_eq!(both_insert.conflicts, 1);
    }
}
