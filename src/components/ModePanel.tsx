import { ListOrdered, Shuffle, Sparkles, RefreshCw } from "lucide-react";
import type { PlaybackMode } from "../lib/types";
import { Button, InfoTip, Segmented, Tooltip } from "./ui";

const DESCRIPTIONS: Record<PlaybackMode, string> = {
  sequential: "Plays the library in order, then loops back to the first track.",
  random: "Picks any track at random each time. Repeats can happen.",
  smart: "Plays every track once per round in a fresh random order, never the same track twice in a row.",
};

export function ModePanel({
  mode,
  onChange,
  onReshuffle,
  trackCount,
}: {
  mode: PlaybackMode;
  onChange: (m: PlaybackMode) => void;
  onReshuffle: () => void;
  trackCount: number;
}) {
  const canShuffle = mode !== "sequential" && trackCount > 1;
  return (
    <section className="panel mode-panel" aria-labelledby="mode-title">
      <div className="mode-panel__row">
        <div className="mode-panel__label">
          <h2 id="mode-title" className="panel__title">Playback Mode</h2>
          <InfoTip label="playback modes">
            <strong>Smart Shuffle</strong> plays every track once per round in a random order and never repeats a track back-to-back, even between rounds. <strong>Random Shuffle</strong> picks freely, so repeats are possible.
          </InfoTip>
        </div>
        <Tooltip content={canShuffle ? "Generate a new random order" : mode === "sequential" ? "Sequential Loop uses the library order" : "Add at least two tracks"}>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={onReshuffle} disabled={!canShuffle}>
            Reshuffle
          </Button>
        </Tooltip>
      </div>
      <div className="mode-panel__control">
          <Segmented<PlaybackMode>
            label="Playback mode"
            size="lg"
            value={mode}
            onChange={onChange}
            options={[
              { value: "sequential", label: "Sequential Loop", icon: <ListOrdered size={15} /> },
              { value: "random", label: "Random Shuffle", icon: <Shuffle size={15} /> },
              { value: "smart", label: "Smart Shuffle", icon: <Sparkles size={15} /> },
            ]}
          />
      </div>
      <p className="mode-panel__desc" key={mode}>
        {DESCRIPTIONS[mode]}
      </p>
    </section>
  );
}
