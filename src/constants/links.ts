export const HELPDESK_URL =
  process.env.NEXT_PUBLIC_HELPDESK_URL || "https://veris-helpdesk.fc-ssc.online/";

export function openHelpdesk(): void {
  if (typeof window !== "undefined") {
    window.open(HELPDESK_URL, "_blank", "noopener,noreferrer");
  }
}

export const HELPDESK_TOAST_ACTION = {
  label: "Submit Ticket",
  onClick: openHelpdesk,
};
