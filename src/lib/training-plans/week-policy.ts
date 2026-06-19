export const MIN_STRUCTURED_DAYS_FOR_KEY_ENDURANCE = 4;

export function hasRoomForKeyEndurance(structuredDaysInWeek: number): boolean {
  return structuredDaysInWeek >= MIN_STRUCTURED_DAYS_FOR_KEY_ENDURANCE;
}
