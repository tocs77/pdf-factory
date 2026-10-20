import { useEffect, useRef, useState } from 'react';

interface UsePageVisibilityProps {
  pageNumber: number;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
}

// Tracks whether the page is on screen and whether it contains the viewport
// center. A single IntersectionObserver rooted at the scrollable container
// produces both signals.
export const usePageVisibility = ({ pageNumber, scrollContainerRef }: UsePageVisibilityProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [isCentered, setIsCentered] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];

        // Check if page is intersecting with the scroll container
        // Use a very low threshold (0.0001) to handle high zoom levels where only a tiny
        // fraction of the page is visible but it's still on screen
        const isNowVisible = entry.isIntersecting && entry.intersectionRatio >= 0.0001;

        // React bails out when the value is unchanged, so no manual check needed
        setInView(isNowVisible);

        // The page is "centered" when its rect straddles the scroll container's
        // vertical center — correct even for pages far larger than the viewport
        const rootBounds = entry.rootBounds;
        if (isNowVisible && rootBounds) {
          const centerY = (rootBounds.top + rootBounds.bottom) / 2;
          const nowCentered = entry.boundingClientRect.top <= centerY && entry.boundingClientRect.bottom >= centerY;
          setIsCentered(nowCentered);
        } else {
          setIsCentered(false);
        }
      },
      {
        root: scrollContainerRef?.current ?? null,
        rootMargin: '300px 0px', // Increase pre-rendering margin for high scales
        // Add very low thresholds (0.0001, 0.001) for high zoom scenarios where large pages
        // have only tiny fractions visible in small viewports
        threshold: [0.0001, 0.001, 0.01, 0.1, 0.2, 0.3, 0.4, 0.5],
      },
    );

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [pageNumber, scrollContainerRef]);

  return { containerRef, inView, isCentered };
};
