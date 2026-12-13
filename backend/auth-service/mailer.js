const nodemailer = require("nodemailer");

function createMailer({ gmailUser, gmailAppPassword }) {
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user: gmailUser,
      pass: gmailAppPassword.replace(/\s+/g, ""),
    },
  });

  return {
    async sendOtp(gmail, otp, purpose) {
      const registration = purpose === "registration";
      await transporter.sendMail({
        from: { name: "FITLIFE", address: gmailUser },
        to: gmail,
        subject: registration
          ? "Verify your FITLIFE email"
          : "Reset your FITLIFE password",
        text: [
          registration
            ? "Use this code to verify your FITLIFE registration:"
            : "Use this code to verify your FITLIFE password reset:",
          "",
          otp,
          "",
          "This code expires in 5 minutes. Do not share it with anyone.",
          "If you did not request this code, you can ignore this email.",
        ].join("\n"),
      });
    },
  };
}

module.exports = createMailer;
