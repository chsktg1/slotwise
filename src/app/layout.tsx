import type { ReactNode } from "react";

export const metadata = {
  title: "Slotwise",
  description: "Appointment booking with race-free slots",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: "2rem auto", maxWidth: 720 }}>
        {children}
      </body>
    </html>
  );
}
