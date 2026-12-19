type CanvasState = {
  activeBookSlug: string | null;
  activeStandaloneFilename: string | null;
  selectedSubject: string | null;
  isDirty: boolean;
};

export function canOpenImportedBook(canvas: CanvasState, subject: string) {
  return !canvas.activeBookSlug && !canvas.activeStandaloneFilename && !canvas.isDirty &&
    (!canvas.selectedSubject || canvas.selectedSubject === subject);
}

export function canFollowFileChange(activeThread: boolean, dirty: boolean, expected: number, current: number) {
  return activeThread && !dirty && expected === current;
}
