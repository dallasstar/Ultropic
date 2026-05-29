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
    <div className="wrap">
      <div className="card">
        <span className="phase">{phase}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <style>{`
        .wrap { padding: 24px 28px; max-width: 720px; }
        .card {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 14px;
          padding: 28px;
        }
        .phase {
          color: var(--u-teal);
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.06em;
          text-transform: uppercase;
        }
        .card h1 { font-size: 22px; font-weight: 500; margin: 6px 0 8px; }
        .card p { color: var(--u-t2); font-size: 14px; line-height: 1.6; }
      `}</style>
    </div>
  );
}
