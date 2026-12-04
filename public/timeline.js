// Shared by the phones, the host page and the server: given the shared state and a moment in
// server time, which track is playing and how far into it are we?
//
// The state only records when the selected track started. Moving on to the next song is never
// announced; every device works it out from the track lengths, so they all change at the same instant.

// The track that follows `index`. A looping track (the metronome) follows itself; the last song wraps to the first.
export function nextIndex(tracks, index) {
  if (tracks[index].loop) return index;
  for (let step = 1; step <= tracks.length; step++) {
    const candidate = (index + step) % tracks.length;
    if (!tracks[candidate].loop) return candidate;
  }
  return index;
}

export function prevIndex(tracks, index) {
  if (tracks[index].loop) return index;
  for (let step = 1; step <= tracks.length; step++) {
    const candidate = (index - step + tracks.length) % tracks.length;
    if (!tracks[candidate].loop) return candidate;
  }
  return index;
}

// Returns { index, pos, trackStart }: the track, the seconds into it, and the server time (ms) of its
// position 0. While paused, trackStart is null. Before a scheduled start, pos is negative.
export function locate(state, tracks, serverNow) {
  let index = Math.min(state.index, tracks.length - 1);
  if (!state.playing) return { index, pos: state.pausedPos, trackStart: null };
  let trackStart = state.startedAt;
  while (serverNow - trackStart >= tracks[index].dur * 1000) {
    trackStart += tracks[index].dur * 1000;
    index = nextIndex(tracks, index);
  }
  return { index, pos: (serverNow - trackStart) / 1000, trackStart };
}
