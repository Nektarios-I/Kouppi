"use client";

import { useEffect, useState } from "react";
import {
  GameSounds, getSoundState, setMasterVolume, setSfxVolume, subscribeToSoundState, toggleMute,
} from "@/lib/sounds";

/** The sounds with their volume, for screens that show or change it. */
export function useSounds() {
  const [state, setState] = useState(getSoundState);
  useEffect(() => subscribeToSoundState(() => setState(getSoundState())), []);
  return { ...state, setMasterVolume, setSfxVolume, toggleMute, sounds: GameSounds };
}

/** Only the sounds. */
export const useGameSounds = () => GameSounds;
