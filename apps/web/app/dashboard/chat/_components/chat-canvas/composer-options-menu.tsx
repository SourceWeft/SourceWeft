"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import { cn } from "@sourceweft/ui-web/lib/utils";

/** The menu's `w-64`. */
const MENU_WIDTH = 256;
/** The widest option panel, `w-80`. */
const PANEL_WIDTH = 320;

/**
 * Whether an option panel has room on either side of the menu. The menu lines
 * up with its button's left edge, and moves left only to stay in the window.
 */
export function optionPanelsFitBeside(
  buttonLeft: number,
  viewportWidth: number,
) {
  const menuLeft = Math.max(
    0,
    Math.min(buttonLeft, viewportWidth - MENU_WIDTH),
  );
  return (
    menuLeft >= PANEL_WIDTH ||
    viewportWidth - menuLeft - MENU_WIDTH >= PANEL_WIDTH
  );
}

const ComposerOptionsContext = createContext<{
  inline: boolean;
  expandedId: string | null;
  setExpandedId: (id: string | null) => void;
}>({ inline: false, expandedId: null, setExpandedId: () => {} });

/**
 * The composer's options menu. A submenu is only ever moved vertically to stay
 * in the window, so where neither side of the menu has room for one, the
 * options open inside the menu instead, one entry at a time.
 */
export function ComposerOptionsMenu({
  trigger,
  children,
}: {
  trigger: ReactNode;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [inline, setInline] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const measure = useCallback(() => {
    const button = triggerRef.current;
    if (!button) return;
    setInline(
      !optionPanelsFitBeside(
        button.getBoundingClientRect().left,
        window.innerWidth,
      ),
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, open]);

  return (
    <ComposerOptionsContext.Provider
      value={{ inline, expandedId, setExpandedId }}
    >
      <DropdownMenu
        onOpenChange={(next) => {
          if (next) {
            measure();
            setExpandedId(null);
          }
          setOpen(next);
        }}
        open={open}
      >
        <DropdownMenuTrigger asChild ref={triggerRef}>
          {trigger}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className={cn("p-1", inline ? "w-80 max-w-[100vw]" : "w-64")}
        >
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </ComposerOptionsContext.Provider>
  );
}

const ENTRY_CLASS =
  "h-9 min-w-0 overflow-hidden rounded-lg px-2 text-xs whitespace-nowrap";

/** One entry of the options menu, with the panel it opens. */
export function ComposerOption({
  id,
  label,
  panelClassName,
  children,
}: {
  id: string;
  label: ReactNode;
  /** Width and padding of the panel when it opens beside the menu. */
  panelClassName: string;
  children: ReactNode;
}) {
  const { inline, expandedId, setExpandedId } = useContext(
    ComposerOptionsContext,
  );
  const entryRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const expanded = inline && expandedId === id;

  useEffect(() => {
    if (!expanded) return;
    // The panel first, then its entry: a panel taller than the menu should
    // still show which entry it belongs to.
    panelRef.current?.scrollIntoView?.({ block: "nearest" });
    entryRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  if (!inline) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ENTRY_CLASS}>
          {label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={panelClassName}>
          {children}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  return (
    <>
      <DropdownMenuItem
        aria-expanded={expanded}
        className={ENTRY_CLASS}
        onSelect={(event) => {
          event.preventDefault();
          setExpandedId(expanded ? null : id);
        }}
        ref={entryRef}
      >
        {label}
        <ChevronRight
          className={cn(
            "ml-auto transition-transform",
            expanded && "rotate-90",
          )}
        />
      </DropdownMenuItem>
      {expanded ? (
        <div className="px-2 pt-1 pb-2" ref={panelRef}>
          {children}
        </div>
      ) : null}
    </>
  );
}
