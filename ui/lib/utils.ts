import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

// shadcn's class-name helper: joins class names and lets a later Tailwind class override an earlier one.
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
