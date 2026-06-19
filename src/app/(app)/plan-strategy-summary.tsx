export default function PlanStrategySummary({
  summary,
  className = "",
}: {
  summary: string | null | undefined;
  className?: string;
}) {
  if (!summary) return null;
  return <p className={`plan-strategy ${className}`.trim()}>{summary}</p>;
}
