import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import darkIcon from "../../maurf-logo/MAURF_darkicon.png";
import lightIcon from "../../maurf-logo/MAURF_lighticon.png";

/**
 * The Maurf icon for the current theme: the light icon in dark mode, the dark
 * icon in light mode. Switching is pure CSS off the root `dark` class that
 * ThemeProvider keeps current, so it follows a theme or system change instantly.
 * The icons are full-bleed squares; callers' rounded-* classes override the
 * default tile corner.
 */
export function MaurfLogo({
  alt = "",
  className,
  style,
}: {
  alt?: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <>
      <img
        src={darkIcon}
        alt={alt}
        draggable={false}
        style={style}
        className={cn("rounded-[22%] object-cover dark:hidden", className)}
      />
      <img
        src={lightIcon}
        alt={alt}
        draggable={false}
        style={style}
        className={cn(
          "hidden rounded-[22%] object-cover dark:inline-block",
          className,
        )}
      />
    </>
  );
}
