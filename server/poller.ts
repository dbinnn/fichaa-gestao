// Await in-flight work on deploy without claiming another queued task.
export function poller(
  work: () => Promise<void>,
  interval: number,
  onError: () => void = () => {},
) {
  let stopped = false,
    pending: Promise<void> | null = null;
  const run = () => {
    if (stopped || pending) return;
    pending = Promise.resolve()
      .then(work)
      .catch(onError)
      .finally(() => {
        pending = null;
      });
  };
  const timer = setInterval(run, interval);
  timer.unref();
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await pending;
  };
}
