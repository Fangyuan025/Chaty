//! Work spread over the cores whose results come back in order.

use rayon::prelude::*;

/// `work` over `items` on every core, its results handed to `take` in the
/// items' own order until `take` says stop. In batches that grow up to `most`,
/// so a search that fills up in the first few items does only those, and no
/// more than a batch is held at once.
pub fn in_order<I: Send, T: Send>(
    most: usize,
    mut items: impl Iterator<Item = I>,
    work: impl Fn(I) -> T + Sync,
    mut take: impl FnMut(T) -> bool,
) {
    let mut batch = most.min(32);
    loop {
        let part: Vec<I> = items.by_ref().take(batch).collect();
        if part.is_empty() {
            return;
        }
        for got in part.into_par_iter().map(&work).collect::<Vec<T>>() {
            if !take(got) {
                return;
            }
        }
        batch = (batch * 2).min(most);
    }
}

#[cfg(test)]
mod tests {
    use super::in_order;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn results_come_in_order_and_stop_when_told() {
        let mut got = Vec::new();
        in_order(100, 0..1000, |i| i * 2, |v| {
            got.push(v);
            true
        });
        assert_eq!(got, (0..1000).map(|i| i * 2).collect::<Vec<_>>());

        let ran = AtomicUsize::new(0);
        let mut n = 0;
        in_order(1024, 0..100_000, |_| ran.fetch_add(1, Ordering::Relaxed), |_| {
            n += 1;
            n < 10
        });
        assert_eq!(n, 10);
        assert_eq!(ran.load(Ordering::Relaxed), 32, "only the first batch was worked on");
    }
}
