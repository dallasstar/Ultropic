import { ImageResponse } from "next/og";

export const alt = "Ultropic — AI running coach for Southeast Asia";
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
          justifyContent: "center",
          padding: "80px",
          background: "#1A1A2E",
          color: "#ffffff",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "24px" }}>
          <div
            style={{
              width: 100,
              height: 100,
              borderRadius: 28,
              background: "#23233f",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#9FE1CB",
              fontSize: 66,
            }}
          >
            U
          </div>
          <div style={{ fontSize: 60 }}>Ultropic</div>
        </div>
        <div style={{ fontSize: 44, marginTop: 44, color: "#c9ccd6" }}>
          Train smarter in the heat.
        </div>
        <div style={{ fontSize: 28, marginTop: 16, color: "#9FE1CB" }}>
          AI running coach for Southeast Asia
        </div>
      </div>
    ),
    { ...size },
  );
}
