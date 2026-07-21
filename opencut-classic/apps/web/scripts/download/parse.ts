const PROGRESS_PATTERN = /\[download\]\s+([\d.]+)%/;

export function parseProgressLine({
	line,
}: {
	line: string;
}): { percent: number } | null {
	const match = PROGRESS_PATTERN.exec(line);
	if (!match) {
		return null;
	}
	return { percent: Number(match[1]) };
}
