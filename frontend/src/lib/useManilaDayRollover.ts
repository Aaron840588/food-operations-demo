"use client";

import { useEffect, useRef } from "react";

import { getManilaToday } from "./utils";

type DateField = readonly [value: string, setValue: (next: string) => void];

/**
 * Keeps "today" default dates correct in a phone app that stays open overnight.
 *
 * When the Manila calendar day changes (checked when the app comes back to the
 * foreground, regains focus, and once a minute), every field still holding the
 * previous day's date moves to the new day. Dates that someone picked on
 * purpose are left alone.
 */
export function useManilaDayRollover(fields: readonly DateField[]): void {
  const dayRef = useRef<string>("");
  const fieldsRef = useRef(fields);

  useEffect(() => {
    fieldsRef.current = fields;
  });

  useEffect(() => {
    dayRef.current = getManilaToday();

    const check = () => {
      const today = getManilaToday();
      const previousDay = dayRef.current;
      if (today === previousDay) return;
      dayRef.current = today;
      for (const [value, setValue] of fieldsRef.current) {
        if (value === previousDay) setValue(today);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", check);
    const intervalId = window.setInterval(check, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
      window.clearInterval(intervalId);
    };
  }, []);
}
