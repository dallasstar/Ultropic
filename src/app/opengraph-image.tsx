import { ImageResponse } from "next/og";

export const alt = "Ultropic — Singapore-first adaptive running coach";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background:
            "linear-gradient(180deg, #1A1A2E 0%, #33263f 52%, #EF7E54 100%)",
          color: "#ffffff",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "22px" }}>
          <div
            style={{
              width: 88,
              height: 88,
              borderRadius: 24,
              background: "#1A1A2E",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
            }}
          >
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: "50%",
                background: "#F4A15D",
              }}
            />
            <div
              style={{ width: 52, height: 4, borderRadius: 4, background: "#9FE1CB" }}
            />
          </div>
          <div style={{ fontSize: 56 }}>Ultropic</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 62 }}>A coach that changes the plan.</div>
          <div style={{ fontSize: 28, marginTop: 14, color: "#FFE3C9" }}>
            Runs in from your watch · workouts back to your watch
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
