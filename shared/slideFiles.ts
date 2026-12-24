// Kept apart from the contracts, whose validation library the presentation pages do not need.

/** Max single slide file size in bytes (15 MiB -> at most 20 chunks of 750 KiB). */
export const SLIDE_MAX_FILE_BYTES = 15 * 1024 * 1024;

export const ALLOWED_SLIDE_EXTENSIONS = ['.pptx', '.ppt', '.pdf', '.key', '.odp'] as const;
