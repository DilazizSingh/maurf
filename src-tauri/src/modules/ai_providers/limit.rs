//! One queue per model, shared by every agent, so several of them working at
//! once keep to the provider's limits and wait instead of failing.
//!
//! A lane lets a number of requests run at the same time. When the provider
//! says it is too many (429, 529), the lane halves that number and everybody in
//! it waits as long as the provider asked; every reply after that opens it a
//! little more.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{sleep_until, Instant};

use super::Failure;

const WIDEST: f64 = 8.0;
const TRIES: u32 = 8;
/// A longer wait (a used-up daily quota) is the user's to know about.
const LONGEST_WAIT: Duration = Duration::from_secs(600);

struct State {
    running: usize,
    width: f64,
    /// Nothing is sent before this.
    open_at: Instant,
}

pub struct Lane {
    state: Mutex<State>,
    freed: Notify,
}

/// A request under way: its place is free again when this is dropped.
pub struct Permit(Arc<Lane>);

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.state().running -= 1;
        self.0.freed.notify_waiters();
    }
}

impl Lane {
    fn new() -> Arc<Self> {
        let state = State { running: 0, width: WIDEST, open_at: Instant::now() };
        Arc::new(Self { state: Mutex::new(state), freed: Notify::new() })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Waits for a place. `waiting` hears how long the provider asked for, or
    /// zero while others are in front.
    async fn enter(self: &Arc<Self>, waiting: &impl Fn(Duration)) -> Permit {
        loop {
            let freed = self.freed.notified();
            tokio::pin!(freed);
            // Counts from here on, so a place freed after the check is not missed.
            freed.as_mut().enable();
            let open_at = {
                let mut s = self.state();
                let now = Instant::now();
                if s.open_at > now {
                    Some(s.open_at)
                } else if (s.running as f64) < s.width.floor() {
                    s.running += 1;
                    return Permit(self.clone());
                } else {
                    None
                }
            };
            waiting(open_at.map_or(Duration::ZERO, |at| at - Instant::now()));
            match open_at {
                // Timers count whole milliseconds and may end just short of it.
                Some(at) => sleep_until(at + Duration::from_millis(1)).await,
                None => freed.await,
            }
        }
    }

    fn worked(&self) {
        let mut s = self.state();
        s.width = (s.width + 1.0 / s.width).min(WIDEST);
    }

    fn refused(&self, wait: Duration) {
        let mut s = self.state();
        let now = Instant::now();
        // Requests refused together are one refusal.
        if s.open_at <= now {
            s.width = (s.width / 2.0).max(1.0);
        }
        s.open_at = s.open_at.max(now + wait);
    }
}

/// The lane for a model; `None` for requests that are not an agent's.
pub fn lane(mode: &str, source: &str, model: &str) -> Option<Arc<Lane>> {
    static LANES: LazyLock<Mutex<HashMap<String, Arc<Lane>>>> = LazyLock::new(Mutex::default);
    if !matches!(mode, "agent" | "ask" | "plan" | "debug" | "subtask" | "subagent") {
        return None;
    }
    let mut lanes = LANES.lock().unwrap_or_else(|e| e.into_inner());
    Some(lanes.entry(format!("{source} {model}")).or_insert_with(Lane::new).clone())
}

/// Sends in the lane's turn, and again when the provider was too busy.
pub async fn send<T, F>(lane: &Arc<Lane>, request: impl Fn() -> F, waiting: impl Fn(Duration)) -> Result<(T, Permit), Failure>
where
    F: std::future::Future<Output = Result<T, Failure>>,
{
    let mut tries = 0;
    loop {
        let permit = lane.enter(&waiting).await;
        let mut failure = match request().await {
            Ok(reply) => {
                lane.worked();
                return Ok((reply, permit));
            }
            Err(failure) => failure,
        };
        if !failure.busy() {
            return Err(failure);
        }
        tries += 1;
        let wait = failure.asked_wait().unwrap_or_else(|| Duration::from_secs(1 << tries.min(6)));
        if tries >= TRIES || wait > LONGEST_WAIT {
            failure.last = true;
            return Err(failure);
        }
        lane.refused(wait);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    use super::super::Headers;
    use super::*;

    fn busy(after: &str) -> Failure {
        let wait = Headers::from([("retry-after".to_owned(), after.to_owned())]);
        Failure { status: Some(429), wait, ..Failure::new("busy".into()) }
    }

    #[tokio::test(start_paused = true)]
    async fn everyone_waits_as_long_as_the_provider_asked() {
        let lane = Lane::new();
        let start = Instant::now();
        let (calls, told) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let request = || async {
            let nth = calls.fetch_add(1, SeqCst);
            tokio::time::sleep(Duration::from_secs(1)).await;
            if nth < 2 { Err(busy("20")) } else { Ok(start.elapsed().as_secs()) }
        };
        let waiting = |d: Duration| {
            told.fetch_max(d.as_secs() as usize, SeqCst);
        };
        let (a, b) = tokio::join!(send(&lane, request, waiting), send(&lane, request, waiting));
        assert_eq!((a.ok().unwrap().0, b.ok().unwrap().0), (22, 22));
        assert!(told.load(SeqCst) >= 19);
        let width = lane.state().width;
        assert!(width > 4.0 && width < 5.0, "halved once, then opening: {width}");
        assert_eq!(lane.state().running, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_full_lane_queues_and_stopping_gives_the_place_back() {
        let lane = Lane::new();
        lane.state().width = 1.0;
        let (_, permit) = send(&lane, || async { Ok(()) }, |_| {}).await.ok().unwrap();
        lane.state().width = 1.0;
        let queued = send(&lane, || async { Ok(()) }, |_| {});
        assert!(tokio::time::timeout(Duration::from_secs(60), queued).await.is_err());
        let next = {
            let lane = lane.clone();
            tokio::spawn(async move { send(&lane, || async { Ok(()) }, |_| {}).await.is_ok() })
        };
        tokio::time::sleep(Duration::from_secs(1)).await;
        drop(permit);
        assert!(next.await.unwrap());
        // Stopped while its request was out.
        let stuck = send(&lane, std::future::pending::<Result<(), Failure>>, |_| {});
        assert!(tokio::time::timeout(Duration::from_secs(1), stuck).await.is_err());
        assert_eq!(lane.state().running, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn it_gives_up_on_quotas_and_after_enough_tries() {
        let lane = Lane::new();
        let calls = AtomicUsize::new(0);
        let attempt = |after: &'static str| {
            let calls = &calls;
            send(
                &lane,
                move || async move {
                    calls.fetch_add(1, SeqCst);
                    Err::<(), _>(busy(after))
                },
                |_| {},
            )
        };
        let failure = attempt("86400").await.err().unwrap();
        assert!(calls.swap(0, SeqCst) == 1 && !failure.retryable(), "the AI SDK must not try again");
        assert!(attempt("1").await.err().unwrap().last);
        assert_eq!(calls.load(SeqCst), TRIES as usize);
        let other = send(&lane, || async { Err::<(), _>(Failure::new("bad request".into())) }, |_| {}).await.err().unwrap();
        assert!(!other.last);
    }

    #[test]
    fn only_agents_share_a_lane() {
        assert!(Arc::ptr_eq(&lane("agent", "p", "m").unwrap(), &lane("subtask", "p", "m").unwrap()));
        assert!(!Arc::ptr_eq(&lane("agent", "p", "m").unwrap(), &lane("agent", "p", "other").unwrap()));
        assert!(lane("autocomplete", "p", "m").is_none());
    }
}
