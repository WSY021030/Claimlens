
import { useCallback, useEffect, useRef, useState } from "react";

const SELECTOR = "[data-source-id], figure[id], .equation[id]";

const TOOLBAR_SCROLL_THRESHOLD = 100;


const getId = (el) =>
  el?.getAttribute("data-source-id") || el?.id || null;

export default function usePaperSelection(iframeRef, htmlUrl) {
  const [selection, setSelection] = useState(null);
  const [toolbar, setToolbar] = useState(null);

  const selectionRef = useRef(null);
  const anchorRef = useRef(null);
  const docRef = useRef(null);
  const suppressClickRef = useRef(false);

  const selectionTargetRef = useRef(null);
  const selectionScrollRef = useRef(null);
  const toolbarDismissedRef = useRef(false);


  const updateSelection = useCallback((next, position) => {
  selectionRef.current = next;
  setSelection(next);
  setToolbar(position);

  toolbarDismissedRef.current = false;

  const win = iframeRef.current?.contentWindow;

  selectionScrollRef.current = win
    ? { x: win.scrollX, y: win.scrollY }
    : null;
  }, [iframeRef]);

    const clearSelection = useCallback(() => {
    const doc = docRef.current;

    // Remove paragraph highlights
    doc?.querySelectorAll(".claimlens-user-selected")
        .forEach(el => el.classList.remove("claimlens-user-selected"));

    // Clear native text selection
    doc?.defaultView?.getSelection()?.removeAllRanges();

    // Reset multi-selection anchor
    anchorRef.current = null;

    // Reset toolbar tracking (NEW)
    selectionTargetRef.current = null;
    selectionScrollRef.current = null;
    toolbarDismissedRef.current = false;

    // Clear selection and hide toolbar
    updateSelection(null, null);
    }, [updateSelection]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    let doc = null;
    let win = null;

    const getElements = () =>
      [...doc.querySelectorAll(SELECTOR)]
        .filter(el => getId(el));

    const getPosition = (rect, fixed = false) => {
      if (fixed) return { fixed: true };

      const iframeRect = iframe.getBoundingClientRect();

      return {
        fixed: false,
        x: iframeRect.left + rect.left + rect.width / 2,
        y: iframeRect.top + rect.top
      };
    };

    const applyParagraphSelection = (ids, clickedEl) => {
      doc.querySelectorAll(".claimlens-user-selected")
        .forEach(el => el.classList.remove("claimlens-user-selected"));

      ids.forEach(id => {
        const el = getElements().find(item => getId(item) === id);
        el?.classList.add("claimlens-user-selected");
      });

      const segments = ids.map(id => {
        const el = getElements().find(item => getId(item) === id);
        return {
          sourceId: id,
          text: el?.innerText?.trim() || el?.textContent?.trim() || ""
        };
      });

      const next = {
        type: "element",
        elementIds: ids,
        text: segments.map(s => s.text).join("\n\n"),
        segments
      };

      selectionTargetRef.current = clickedEl;

      updateSelection(
        next,
        getPosition(clickedEl.getBoundingClientRect(), ids.length > 1)
      );
    };

    const handleClick = event => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }

      if (!(event.target instanceof win.Element)) return;
      if (event.target.closest("a[href]")) return;

      const el = event.target.closest(SELECTOR);
      if (!el) {
        clearSelection();
        return;
      }

      const id = getId(el);
      if (!id) return;

      const current = selectionRef.current;
      const currentIds =
        current?.type === "element" ? current.elementIds : [];

      let nextIds = [id];

      if (event.ctrlKey || event.metaKey) {
        nextIds = currentIds.includes(id)
          ? currentIds.filter(x => x !== id)
          : [...currentIds, id];
        anchorRef.current = id;
      } else if (event.shiftKey && anchorRef.current) {
        const elements = getElements();
        const start = elements.findIndex(
          item => getId(item) === anchorRef.current
        );
        const end = elements.findIndex(item => getId(item) === id);

        if (start >= 0 && end >= 0) {
          nextIds = elements
            .slice(Math.min(start, end), Math.max(start, end) + 1)
            .map(getId);
        }
      } else {
        anchorRef.current = id;
      }

      if (!nextIds.length) {
        clearSelection();
        return;
      }

      applyParagraphSelection(nextIds, el);
    };

    const handleMouseUp = event => {
      const nativeSelection = win.getSelection();
      const text = nativeSelection?.toString().trim();

      if (!text || nativeSelection.isCollapsed) return;

      const range = nativeSelection.getRangeAt(0);

      if (!doc.body.contains(range.commonAncestorContainer)) return;

      suppressClickRef.current = true;

      doc.querySelectorAll(".claimlens-user-selected")
        .forEach(el => el.classList.remove("claimlens-user-selected"));

      const sourceElements = getElements().filter(el => {
        try {
          return range.intersectsNode(el);
        } catch {
          return false;
        }
      });


      const elementIds = [...new Set(sourceElements.map(getId))];

      const rect = range.getBoundingClientRect();
      selectionTargetRef.current = range.cloneRange();

      // Preserve text per source element.
      // Canonical offsets will be resolved in usePaperChat.
      const segments = sourceElements.map((el) => {
        const elementRange = doc.createRange();
        elementRange.selectNodeContents(el);

        const overlap = range.cloneRange();

        if (
          range.compareBoundaryPoints(
            win.Range.START_TO_START,
            elementRange
          ) < 0
        ) {
          overlap.setStart(
            elementRange.startContainer,
            elementRange.startOffset
          );
        }

        if (
          range.compareBoundaryPoints(
            win.Range.END_TO_END,
            elementRange
          ) > 0
        ) {
          overlap.setEnd(
            elementRange.endContainer,
            elementRange.endOffset
          );
        }

        return {
          sourceId: getId(el),
          text: overlap.toString(),
        };
      }).filter((segment) => segment.sourceId && segment.text);

      updateSelection(
        {
          type: "text",
          elementIds,
          text,
          segments,
        },
        getPosition(rect)
      );
    };

    const handleKeyDown = event => {
      if (event.key === "Escape") clearSelection();
    };

    const handleScroll = () => {
        const current = selectionRef.current;

        if (!current || !selectionScrollRef.current) return;
        // Multi-paragraph selection: keep toolbar visible
        if (
            current.type === "element" &&
            current.elementIds.length > 1
        ) {
            return;
        }

        const distance = Math.hypot(
            win.scrollX - selectionScrollRef.current.x,
            win.scrollY - selectionScrollRef.current.y
        );

        if (distance >= TOOLBAR_SCROLL_THRESHOLD) {
            toolbarDismissedRef.current = true;
            setToolbar(null);
            return;
        }

        if (toolbarDismissedRef.current) return;

        // Multi-selection toolbar stays fixed.
        if (
            current.type === "element" &&
            current.elementIds.length > 1
        ) {
            return;
        }

        const target = selectionTargetRef.current;
        if (!target) return;

        const rect = target.getBoundingClientRect();

        setToolbar(getPosition(rect));
        };

        const attach = () => {
            detach();

            try {
                doc = iframe.contentDocument;
                win = iframe.contentWindow;
                if (!doc || !win) return;
            } catch {
                return;
            }

            docRef.current = doc;

            doc.addEventListener("click", handleClick);
            doc.addEventListener("mouseup", handleMouseUp);
            doc.addEventListener("keydown", handleKeyDown);

            // 
            win.addEventListener("scroll", handleScroll, {
                passive: true,
            });
        };

        const detach = () => {
        if (doc) {
            doc.removeEventListener("click", handleClick);
            doc.removeEventListener("mouseup", handleMouseUp);
            doc.removeEventListener("keydown", handleKeyDown);
        }

        // 
        win?.removeEventListener("scroll", handleScroll);
        };

    iframe.addEventListener("load", attach);

    if (iframe.contentDocument?.readyState === "complete") {
      attach();
    }

    return () => {
      iframe.removeEventListener("load", attach);
      detach();
      docRef.current = null;
    };
  }, [iframeRef, htmlUrl, clearSelection, updateSelection]);

  useEffect(() => {
    clearSelection();
  }, [htmlUrl, clearSelection]);

  return {
    selection,
    toolbar,
    clearSelection
  };
}
