import { useCallback, useEffect, useRef, useState } from 'react';

interface UsePageVisibilityProps {
  pageNumber: number;
  scale: number;
}

// Tracks whether the page is on screen and whether it contains the viewport center
export const usePageVisibility = ({ pageNumber, scale }: UsePageVisibilityProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [isCentered, setIsCentered] = useState(false);

  // Helper function to check if this page contains the center of the viewport
  const checkIfPageContainsViewportCenter = useCallback(() => {
    if (!containerRef.current) return false;

    // Get viewport dimensions and calculate midpoint
    const viewportHeight = window.innerHeight;
    const viewportCenter = window.scrollY + viewportHeight / 2;

    // Get page position
    const rect = containerRef.current.getBoundingClientRect();
    const pageTop = window.scrollY + rect.top;
    const pageBottom = pageTop + rect.height;

    // Check if viewport center is within this page
    return viewportCenter >= pageTop && viewportCenter <= pageBottom;
  }, []);

  // Remove console log from visibility changes
  useEffect(() => {
    if (!containerRef.current) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];

        // Check if page is intersecting with the viewport
        // Use a very low threshold (0.0001) to handle high zoom levels where only a tiny
        // fraction of the page is visible but it's still on screen
        const isNowVisible = entry.isIntersecting && entry.intersectionRatio >= 0.0001;

        // Only update state if visibility actually changed to prevent unnecessary re-renders
        if (isNowVisible !== inView) {
          setInView(isNowVisible);
        }

        // Check if this page contains the center point of the viewport
        if (isNowVisible) {
          const nowCentered = checkIfPageContainsViewportCenter();
          setIsCentered(nowCentered);
        } else {
          setIsCentered(false);
        }
      },
      {
        rootMargin: '300px 0px', // Increase pre-rendering margin for high scales
        // Add very low thresholds (0.0001, 0.001) for high zoom scenarios where large pages
        // have only tiny fractions visible in small viewports
        threshold: [0.0001, 0.001, 0.01, 0.1, 0.2, 0.3, 0.4, 0.5],
      },
    );

    const currentContainer = containerRef.current; // Capture ref value
    if (currentContainer) {
      observer.observe(currentContainer);
    }

    // Also set up scroll handler to check centering continuously
    const handleScroll = () => {
      if (inView) {
        const nowCentered = checkIfPageContainsViewportCenter();
        setIsCentered(nowCentered);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      if (currentContainer) {
        observer.unobserve(currentContainer);
      }
      window.removeEventListener('scroll', handleScroll);
    };
  }, [inView, pageNumber, scale, checkIfPageContainsViewportCenter]);

  // Track when the page is centered in the viewport
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          // Consider page "centered" when it's more than 50% visible
          const newIsCentered = entry.isIntersecting && entry.intersectionRatio >= 0.5;

          if (newIsCentered !== isCentered) {
            setIsCentered(newIsCentered);
          }
        });
      },
      {
        threshold: [0, 0.1, 0.5, 0.9], // Check multiple thresholds for better precision
      },
    );

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      observer.disconnect();
    };
  }, [pageNumber, isCentered]);

  return { containerRef, inView, isCentered };
};
