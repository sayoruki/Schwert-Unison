/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import {
  DEFAULT_EXPANDED_GROUPS,
  NAVIGATION_GROUPS,
  findGroupIdForSection,
  type NavigationGroupId,
  type StudioSection,
} from './navigationConfig.ts';

export interface NavigationDrawerProps {
  id: string;
  isOpen: boolean;
  activeSection: StudioSection;
  onClose: () => void;
  onSelectSection: (section: StudioSection) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function NavigationDrawer({
  id,
  isOpen,
  activeSection,
  onClose,
  onSelectSection,
  returnFocusRef,
}: NavigationDrawerProps) {
  const [expandedGroups, setExpandedGroups] = useState<Record<NavigationGroupId, boolean>>(
    DEFAULT_EXPANDED_GROUPS,
  );
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  // Keep the group containing the active route visible when navigating via history or actions.
  useEffect(() => {
    const groupId = findGroupIdForSection(activeSection);
    if (!groupId) return;
    setExpandedGroups((prev) => (prev[groupId] ? prev : { ...prev, [groupId]: true }));
  }, [activeSection]);

  // Focus entry on open, Escape close, Tab trap, body scroll lock, and focus restoration on close.
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      const focusRaf = window.requestAnimationFrame(() => {
        closeButtonRef.current?.focus();
      });

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }

        if (event.key === 'Tab') {
          const drawer = drawerRef.current;
          if (!drawer) return;
          const focusable = Array.from(
            drawer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
          ).filter((el) => el.offsetParent !== null);
          if (focusable.length === 0) return;

          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          const activeEl = document.activeElement as HTMLElement | null;

          if (event.shiftKey) {
            if (!activeEl || activeEl === first || !drawer.contains(activeEl)) {
              event.preventDefault();
              last.focus();
            }
          } else if (!activeEl || activeEl === last || !drawer.contains(activeEl)) {
            event.preventDefault();
            first.focus();
          }
        }
      };

      document.addEventListener('keydown', handleKeyDown);
      return () => {
        window.cancelAnimationFrame(focusRaf);
        document.body.style.overflow = previousOverflow;
        document.removeEventListener('keydown', handleKeyDown);
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusRef.current?.focus();
    }
    return undefined;
  }, [isOpen, onClose, returnFocusRef]);

  const handleToggleGroup = (groupId: NavigationGroupId) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  const handleSelect = (section: StudioSection) => {
    onSelectSection(section);
    onClose();
  };

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px] transition-opacity duration-200 ease-out motion-reduce:transition-none ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      <aside
        ref={drawerRef}
        id={id}
        role="dialog"
        aria-modal={isOpen ? 'true' : undefined}
        aria-label="Workspace navigation"
        aria-hidden={!isOpen}
        inert={!isOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-[88vw] max-w-[300px] md:w-[280px] xl:w-[300px] flex-col border-r border-slate-800/90 bg-[#0d121c] text-slate-100 shadow-2xl shadow-black/50 transition-transform duration-200 ease-out motion-reduce:transition-none ${
          isOpen ? 'translate-x-0 pointer-events-auto' : '-translate-x-full pointer-events-none'
        }`}
      >
        <div className="flex h-[57px] shrink-0 items-center justify-between gap-3 border-b border-slate-800/90 px-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-white">
              RPG Development Gen 2
            </p>
            <p className="truncate text-[11px] text-slate-400">Studio Workspaces</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close navigation menu"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800/80 hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400"
          >
            <X className="h-4.5 w-4.5" aria-hidden={true} />
          </button>
        </div>

        <nav
          aria-label="Studio modules"
          className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-3"
        >
          {NAVIGATION_GROUPS.map((group, groupIndex) => {
            const isExpanded = expandedGroups[group.id];
            const listId = `${id}-group-${group.id}`;

            return (
              <div
                key={group.id}
                className={
                  groupIndex > 0 ? 'border-t border-slate-800/75 pt-3' : undefined
                }
              >
                <button
                  type="button"
                  onClick={() => handleToggleGroup(group.id)}
                  aria-expanded={isExpanded}
                  aria-controls={listId}
                  className="flex min-h-[36px] w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-semibold tracking-wide text-slate-400 hover:bg-slate-800/50 hover:text-slate-200 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400"
                >
                  <span className="truncate">{group.label}</span>
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden={true} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden={true} />
                  )}
                </button>

                <ul
                  id={listId}
                  hidden={!isExpanded}
                  className={isExpanded ? 'mt-1 space-y-1' : 'hidden'}
                >
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeSection === item.section;

                    return (
                      <li key={item.section}>
                        <button
                          type="button"
                          onClick={() => handleSelect(item.section)}
                          aria-current={isActive ? 'page' : undefined}
                          className={`flex min-h-[40px] w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 ${
                            isActive
                              ? 'border-indigo-400/40 bg-indigo-500/15 text-white'
                              : 'border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-white'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              isActive ? 'text-indigo-300' : 'text-slate-400'
                            }`}
                            aria-hidden={true}
                          />
                          <span className="truncate">{item.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>
      </aside>
    </>
  );
}
