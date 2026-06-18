export default function TrainingBasisSummary({
  items,
  className = "",
}: {
  items: string[];
  className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className={`training-basis ${className}`.trim()}>
      {items.map((item) => (
        <span key={item}>{item}</span>
      ))}
    </div>
  );
}
