export default function ComingSoon({
  title,
  phase,
  description,
}: {
  title: string;
  phase: string;
  description: string;
}) {
  return (
    <div className="cs-view">
      <div className="card">
        <span className="phase">{phase}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </div>
  );
}
