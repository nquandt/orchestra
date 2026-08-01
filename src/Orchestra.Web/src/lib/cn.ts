import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge class names, with later Tailwind utilities beating earlier ones.
 *
 * Plain string concatenation does not work for Tailwind: `"p-2" + " p-4"` leaves
 * both classes in the DOM and the winner is whichever CSS rule the stylesheet
 * happens to emit last, not the one the caller passed. `twMerge` resolves the
 * conflict by utility group, which is what makes a `className` prop on a
 * primitive actually able to override the primitive's own styling.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
