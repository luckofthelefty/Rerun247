// Moving a row of the Up next list by hand. Pure.
//
// The list is a forecast: the queue first, then the showings at their times, with the
// rotation filling the rest. A row can be moved two ways and no other: into the queue, which
// plays in its own order ahead of everything, or to another place in the rotation's order.
// A showing's episodes keep the order their show has (the Schedule tab changes that).
//   rows  the list as it was shown, [{ videoId, from }], from: queue | schedule | held | rotation
//   from  the row that is moved; to: the place it is given in the list (both counted from 0)
//   inRotation(videoId)  whether the rotation may play the video
// Changes the plan and answers { ok: true }, or { error } with the plan left as it was.
export function moveUpNext(plan, rows, from, to, inRotation = () => true) {
  const changed = { error: 'The list has changed. Try again.' };
  const row = (rows || [])[from];
  if (!row || !Number.isInteger(to) || to < 0 || to >= rows.length) return changed;
  if (from === to) return { ok: true };
  if (row.from === 'schedule') return { error: "A show's episodes keep their order. Change it on the Schedule tab." };
  if (row.from === 'held') return { error: 'That video carries on where it was cut off, so it keeps its place.' };

  const id = row.videoId;
  const rest = rows.filter((_, i) => i !== from);
  const above = rest.slice(0, to);
  const over = above[above.length - 1];
  const under = rest[to];
  const queued = (r) => r.from === 'queue';
  const queue = (plan.queue || []).filter((x) => x !== id);
  const bag = (plan.bag || []).filter((x) => x !== id);

  const intoQueue = (at) => {
    if (at < 0) return changed;
    queue.splice(at, 0, id);
    plan.queue = queue;
    return { ok: true };
  };
  const intoBag = (at) => {
    if (at < 0) return changed;
    if (!inRotation(id)) return { error: 'That video is not in the rotation, so it can only wait in the queue.' };
    bag.splice(at, 0, id);
    plan.bag = bag;
    plan.queue = queue;
    if (!(plan.seen || []).includes(id)) plan.seen = [...(plan.seen || []), id];
    return { ok: true };
  };
  const afterInQueue = () => intoQueue(over ? queue.indexOf(over.videoId) + 1 || -1 : 0);

  // A queued video moved among the queued ones stays queued.
  if (queued(row) && above.every(queued)) return afterInQueue();
  if (under && queued(under)) return intoQueue(queue.indexOf(under.videoId));
  if (under && under.from === 'rotation') return intoBag(bag.indexOf(under.videoId));
  // Dropped above a showing with nothing but the queue before it: it plays before the showing.
  if (above.every(queued)) return afterInQueue();
  if (over.from === 'rotation') return intoBag(bag.indexOf(over.videoId) + 1 || -1);
  return { error: 'It cannot go between scheduled videos. Drop it above them to play it first.' };
}
