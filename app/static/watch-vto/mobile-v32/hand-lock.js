// Which physical hand (Left/Right) the watch is locked to.
//
// MediaPipe's handedness label is only trustworthy while the palm triangle is
// openly visible. Edge-on wrists flicker to the opposite label for many frames
// at high confidence, so edge-on frames never vote. A lock that was first taken
// from an edge-on view is provisional and yields quickly to flat evidence; a
// lock confirmed by flat views needs sustained flat evidence to change.
const MIN_SCORE = 0.8;
const CONFIRM_FRAMES = 3;
const SWITCH_PROVISIONAL = 2;
const SWITCH_CONFIRMED = 8;

export function createHandLock() {
  let handedness = null, confirmed = false, agree = 0, oppose = 0;
  return {
    get handedness() { return handedness; },
    get confirmed() { return confirmed; },
    reset() { handedness = null; confirmed = false; agree = oppose = 0; },
    // Returns true when the lock changed hands on this observation.
    observe(label, score, flat) {
      if (label !== "Left" && label !== "Right") return false;
      if (!handedness) {
        handedness = label;
        confirmed = false;
        agree = oppose = 0;
      }
      const reliable = flat && score >= MIN_SCORE;
      if (label === handedness) {
        oppose = 0;
        if (reliable && ++agree >= CONFIRM_FRAMES) confirmed = true;
        return false;
      }
      if (!reliable) return false;
      agree = 0;
      if (++oppose < (confirmed ? SWITCH_CONFIRMED : SWITCH_PROVISIONAL)) return false;
      handedness = label;
      confirmed = false;
      agree = 1;
      oppose = 0;
      return true;
    },
  };
}
