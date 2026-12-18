"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export function usePopover({ hoverDelay = 200, blurBeforeClose = false }: { hoverDelay?: number; blurBeforeClose?: boolean } = {}) {
  const [isOpen, setIsOpen] = useState(false);
  const [containerEl, setContainerEl] = useState<HTMLElement | null>(null);
  const [contentEl, setContentEl] = useState<HTMLElement | null>(null);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toggle = useCallback(() => setIsOpen((prev) => !prev), []);
  const close = useCallback(() => setIsOpen(false), []);
  const open = useCallback(() => setIsOpen(true), []);

  const setContainerRef = useCallback((node: HTMLDivElement | null) => {
    setContainerEl(node);
  }, []);

  const setContentRef = useCallback((node: HTMLDivElement | null) => {
    setContentEl(node);
  }, []);

  const handleMouseEnter = useCallback(() => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setIsOpen(true), hoverDelay);
  }, [hoverDelay]);

  const handleMouseLeave = useCallback(() => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setIsOpen(false), 150);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen || !containerEl) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (containerEl.contains(target) || contentEl?.contains(target)) return;
      const focus = document.activeElement;
      if (blurBeforeClose && focus instanceof HTMLInputElement && contentEl?.contains(focus)) focus.blur();
      setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, containerEl, contentEl, blurBeforeClose]);

  return {
    isOpen,
    toggle,
    close,
    open,
    containerEl,
    setContainerRef,
    setContentRef,
    handleMouseEnter,
    handleMouseLeave,
  };
}
