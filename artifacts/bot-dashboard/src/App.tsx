import { useEffect, useState } from "react";

export default function App() {
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div style={{
      minHeight: "100vh",
      background: "linear-gradient(135deg, #0f0c29, #302b63, #24243e)",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: "'Segoe UI', sans-serif",
      color: "#fff",
      padding: "20px",
    }}>
      <div style={{
        background: "rgba(255,255,255,0.05)",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: "24px",
        padding: "48px 40px",
        maxWidth: "480px",
        width: "100%",
        textAlign: "center",
        backdropFilter: "blur(12px)",
        boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
      }}>
        <div style={{ fontSize: "64px", marginBottom: "16px" }}>🚀</div>
        <h1 style={{ fontSize: "28px", fontWeight: 700, marginBottom: "8px", background: "linear-gradient(90deg, #9945FF, #14F195)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
          METEORA Bot
        </h1>
        <p style={{ color: "rgba(255,255,255,0.6)", fontSize: "14px", marginBottom: "32px" }}>
          Solana Trading Bot — Running 24/7
        </p>

        <div style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "10px",
          background: "rgba(20, 241, 149, 0.1)",
          border: "1px solid rgba(20, 241, 149, 0.3)",
          borderRadius: "12px",
          padding: "14px 20px",
          marginBottom: "24px",
        }}>
          <div style={{ width: "10px", height: "10px", borderRadius: "50%", background: "#14F195", boxShadow: "0 0 8px #14F195", animation: "pulse 2s infinite" }} />
          <span style={{ color: "#14F195", fontWeight: 600, fontSize: "15px" }}>Bot is Online</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginBottom: "28px" }}>
          {[
            { label: "Platform", value: "Telegram" },
            { label: "Network", value: "Solana" },
            { label: "Status", value: "Active" },
          ].map(({ label, value }) => (
            <div key={label} style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              background: "rgba(255,255,255,0.04)",
              borderRadius: "10px",
              padding: "10px 16px",
              border: "1px solid rgba(255,255,255,0.06)",
            }}>
              <span style={{ color: "rgba(255,255,255,0.5)", fontSize: "13px" }}>{label}</span>
              <span style={{ color: "#fff", fontWeight: 500, fontSize: "13px" }}>{value}</span>
            </div>
          ))}
        </div>

        <p style={{ color: "rgba(255,255,255,0.3)", fontSize: "12px" }}>
          {time.toUTCString()}
        </p>
      </div>

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
      `}</style>
    </div>
  );
}
