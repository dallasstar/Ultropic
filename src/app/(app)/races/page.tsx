import {
  getRacesByUserId,
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { isScreenshotMode } from "@/lib/screenshot-mode";
import { requireSession } from "@/lib/session";
import { todayInTimeZone } from "@/lib/time";

import RacesClient, { type RaceView } from "./races-client";

export default async function RacesPage() {
  const session = await requireSession();
  const [races, training, tz] = await Promise.all([
    getRacesByUserId(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
    getUserTimezone(session.user.id),
  ]);

  const view: RaceView[] = races.map((r) => ({
    raceId: r.raceId,
    name: r.name,
    raceDate: r.raceDate,
    priority: r.priority,
    distance: r.distance,
    distanceUnit: r.distanceUnit,
    elevationGain: r.elevationGain,
    elevationUnit: r.elevationUnit,
    targetSurface: r.targetSurface,
    targetTimeMinutes: r.targetTimeMinutes,
    ambition: r.ambition,
    notes: r.notes,
    status: r.status,
    resultTimeMinutes: r.resultTimeMinutes,
    resultDistance: r.resultDistance,
  }));

  return (
    <RacesClient
      races={view}
      anchorRaceId={training?.anchorRaceId ?? null}
      screenshotMode={isScreenshotMode()}
      today={todayInTimeZone(tz)}
    />
  );
}
