import nodemailer from "nodemailer";

const smtpEmail = process.env.SMTP_EMAIL;
const smtpPassword = process.env.SMTP_APP_PASSWORD;

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: smtpEmail,
    pass: smtpPassword,
  },
});

// Sends a result email to the user based on the verification decision.
export async function sendRegistrationResultEmail(to: string, registrationStatus: string): Promise<{ sent: boolean; mocked?: boolean }> {
  const htmlContent = registrationStatus === "approved" ? `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 20px; border-bottom: 2px solid #2E7D32; padding-bottom: 20px;">
        <h2 style="color: #1B5E20; margin: 0; font-size: 24px;">USSC Connect</h2>
        <p style="color: #666666; margin: 5px 0 0 0; font-size: 14px;">Self-Registration Verification</p>
      </div>
      
      <div style="padding: 10px 0; color: #333333; line-height: 1.6;">
        <p>Hello,</p>
        <p>Thank you for initiating your self-registration process. Your ${registrationStatus} registration has been recorded.</p>
        
      </div>
      
      <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #eeeeee; font-size: 12px; color: #999999;">
        <p>© 2026 VERIS. All rights reserved.</p>
      </div>
    </div>
  `: `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 20px; border-bottom: 2px solid #2E7D32; padding-bottom: 20px;">
        <h2 style="color: #1B5E20; margin: 0; font-size: 24px;">USSC Connect</h2>
        <p style="color: #666666; margin: 5px 0 0 0; font-size: 14px;">Self-Registration Verification</p>
      </div>
      
      <div style="padding: 10px 0; color: #333333; line-height: 1.6;">
        <p>Hello,</p>
        <p>Thank you for initiating your self-registration process. However, we are unable to verify your credentials. Please contact the appropriate authorities for assistance or send an email to <a href="mailto:[ussc.baybay@vsu.edu.ph]">ussc.baybay@vsu.edu.ph</a>.</p>
        
      </div>
      
      <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #eeeeee; font-size: 12px; color: #999999;">
        <p>© 2026 VERIS. All rights reserved.</p>
      </div>
    </div>
  `;

  if (!smtpEmail || !smtpPassword) {
    console.log("[sendRegistrationResultEmail] SMTP not configured — status email to:", to, "status:", registrationStatus);
    return { sent: false, mocked: true };
  }

  await transporter.sendMail({
    from: `"USSC Connect" <${smtpEmail}>`,
    to,
    subject: "USSC Freshman Registration Status",
    text: `Your Self-Registration status is ${registrationStatus}.`,
    html: htmlContent,
  });

  return { sent: true };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Notifies a student at their newly verified email address when an organization
 * officer approves or rejects their record & email update request.
 */
export async function sendRecordUpdateDecisionEmail(
  to: string,
  decision: "approved" | "rejected",
  rejectionReason?: string | null
): Promise<{ sent: boolean; mocked?: boolean }> {
  const isApproved = decision === "approved";
  const reasonBlock =
    !isApproved && rejectionReason?.trim()
      ? `<p style="background-color: #FEF2F2; border-left: 3px solid #DC2626; padding: 10px 14px; color: #7F1D1D; border-radius: 4px; margin: 16px 0;"><strong>Reason:</strong> ${escapeHtml(rejectionReason.trim())}</p>`
      : "";

  const htmlContent = isApproved
    ? `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 20px; border-bottom: 2px solid #2E7D32; padding-bottom: 20px;">
        <h2 style="color: #1B5E20; margin: 0; font-size: 24px;">USSC Connect</h2>
        <p style="color: #666666; margin: 5px 0 0 0; font-size: 14px;">Student Record Update Approved</p>
      </div>
      <div style="padding: 10px 0; color: #333333; line-height: 1.6;">
        <p>Hello,</p>
        <p>Your student record update request has been <strong>approved</strong> by your organization officer. Your updated information is now active on USSC Connect.</p>
      </div>
      <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #eeeeee; font-size: 12px; color: #999999;">
        <p>© 2026 VERIS. All rights reserved.</p>
      </div>
    </div>
  `
    : `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 20px; border-bottom: 2px solid #2E7D32; padding-bottom: 20px;">
        <h2 style="color: #1B5E20; margin: 0; font-size: 24px;">USSC Connect</h2>
        <p style="color: #666666; margin: 5px 0 0 0; font-size: 14px;">Student Record Update Status</p>
      </div>
      <div style="padding: 10px 0; color: #333333; line-height: 1.6;">
        <p>Hello,</p>
        <p>Your recent student record update request could not be approved at this time.</p>
        ${reasonBlock}
        <p>You may submit a new request with a clear copy of your Certificate of Registration (COR), or contact your Student Council officer / <a href="mailto:ussc.baybay@vsu.edu.ph">ussc.baybay@vsu.edu.ph</a> for assistance.</p>
      </div>
      <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #eeeeee; font-size: 12px; color: #999999;">
        <p>© 2026 VERIS. All rights reserved.</p>
      </div>
    </div>
  `;

  if (!smtpEmail || !smtpPassword) {
    console.log(
      "[sendRecordUpdateDecisionEmail] SMTP not configured — decision email to:",
      to,
      "decision:",
      decision
    );
    return { sent: false, mocked: true };
  }

  await transporter.sendMail({
    from: `"USSC Connect" <${smtpEmail}>`,
    to,
    subject: isApproved
      ? "USSC Connect — Student Record Update Approved"
      : "USSC Connect — Student Record Update Not Approved",
    text: isApproved
      ? "Your student record update request has been approved and is now active on USSC Connect."
      : `Your student record update request was not approved.${rejectionReason ? ` Reason: ${rejectionReason}` : ""} Please submit a new request with a clear COR or contact your organization officer.`,
    html: htmlContent,
  });

  return { sent: true };
}