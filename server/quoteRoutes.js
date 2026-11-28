
import express from "express";
import multer from "multer";
import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

const router = express.Router();

// ---------------- FILE UPLOAD ----------------

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
  },
  fileFilter: (_req, file, cb) => {
    const allowed = [
      "application/pdf",
      "image/jpeg",
      "image/png",
      "image/webp",
    ];

    if (allowed.includes(file.mimetype)) {
      return cb(null, true);
    }

    cb(new Error("Only PDF, JPG, PNG and WEBP files are allowed."));
  },
});

// ---------------- SUPABASE ----------------

function getSupabase() {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key) {
    throw new Error("Supabase environment variables are missing.");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

// ---------------- QUOTE SUBMISSION ----------------

// Handle file upload errors
router.post(
  "/",
  (req, res, next) => {
    upload.single("file")(req, res, (error) => {
      if (error) {
        const status =
          error instanceof multer.MulterError &&
          error.code === "LIMIT_FILE_SIZE"
            ? 413
            : 400;

        return res.status(status).json({
          success: false,
          message: error.message || "Invalid file upload.",
        });
      }

      next();
    });
  },

  async (req, res) => {
    try {
      const formData = { ...req.body };
      const uploadedFile = req.file || null;

      // ---------------- PARSE SERVICES ----------------

      if (typeof formData.services === "string") {
        try {
          formData.services = JSON.parse(formData.services);
        } catch {
          formData.services = formData.services
            ? [formData.services]
            : [];
        }
      }

      if (!Array.isArray(formData.services)) {
        formData.services = [];
      }

      // ---------------- VALIDATION ----------------

      const name = formData.name?.trim();
      const email = formData.email?.trim();
      const phone = formData.phone?.trim();
      const projectType = formData.projectType?.trim();

      if (!name || !email || !phone || !projectType) {
        return res.status(400).json({
          success: false,
          message:
            "Name, email, phone and project type are required.",
        });
      }

      if (name.length < 2 || name.length > 100) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid name.",
        });
      }

      const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!emailPattern.test(email) || email.length > 254) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid email address.",
        });
      }

      if (!/^[+0-9() -]{8,20}$/.test(phone)) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid phone number.",
        });
      }

      if (projectType.length > 100) {
        return res.status(400).json({
          success: false,
          message: "Invalid project type.",
        });
      }

      // ---------------- QUOTE DATA ----------------

      const quoteData = {
        ...formData,
        name,
        email,
        phone,
        projectType,
        requestType: "Quote Request",
        submittedAt: new Date().toISOString(),

        floorPlan: uploadedFile
          ? {
              fileName: uploadedFile.originalname,
              mimeType: uploadedFile.mimetype,
              size: uploadedFile.size,
            }
          : null,

        emailStatus: "pending",
      };

      // ---------------- SAVE TO SUPABASE ----------------

      const supabase = getSupabase();

      const { data: record, error: dbError } = await supabase
        .from("admin_records")
        .insert({
          kind: "enquiry",
          data: quoteData,
        })
        .select("id, kind, data, created_at")
        .single();

      if (dbError) {
        throw dbError;
      }

      // ---------------- SEND EMAIL USING GMAIL SMTP ----------------

      let emailSent = false;

      try {
        const {
          EMAIL_USER,
          EMAIL_APP_PASSWORD,
          CONTACT_RECEIVER,
        } = process.env;

        if (
          !EMAIL_USER ||
          !EMAIL_APP_PASSWORD ||
          !CONTACT_RECEIVER
        ) {
          throw new Error(
            "Gmail email environment variables are missing."
          );
        }

        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: {
            user: EMAIL_USER,
            pass: EMAIL_APP_PASSWORD,
          },
        });

        const details = Object.entries(formData)
          .map(([key, value]) => {
            const displayValue = Array.isArray(value)
              ? value.join(", ")
              : String(value ?? "");

            return `${key}: ${displayValue}`;
          })
          .join("\n");

        await transporter.sendMail({
          from: `"PRO Vistaar Website" <${EMAIL_USER}>`,
          to: CONTACT_RECEIVER,

          replyTo: {
            name,
            address: email,
          },

          subject: `New PRO Vistaar Quote Request — ${name}`,

          text: [
            "NEW PRO VISTAAR QUOTE REQUEST",
            "",
            details,
            "",
            `Floor Plan: ${
              uploadedFile?.originalname || "Not uploaded"
            }`,
            `Record ID: ${record.id}`,
          ].join("\n"),

          attachments: uploadedFile
            ? [
                {
                  filename: uploadedFile.originalname,
                  content: uploadedFile.buffer,
                  contentType: uploadedFile.mimetype,
                },
              ]
            : [],
        });

        emailSent = true;
      } catch (emailError) {
        console.error(
          "Quote email failed:",
          emailError.message
        );
      }

      // ---------------- UPDATE EMAIL STATUS ----------------

      const { error: updateError } = await supabase
        .from("admin_records")
        .update({
          data: {
            ...quoteData,
            emailStatus: emailSent ? "sent" : "failed",
          },
        })
        .eq("id", record.id);

      if (updateError) {
        console.error(
          "Quote email status update failed:",
          updateError.message
        );
      }

      // ---------------- RESPONSE ----------------

      return res.status(201).json({
        success: true,
        message: emailSent
          ? "Quote request submitted successfully."
          : "Quote request saved, but email delivery failed.",
        recordId: record.id,
        emailSent,
      });

    } catch (error) {
      console.error("Quote submission error:", error);

      return res.status(500).json({
        success: false,
        message:
          "Could not submit quote request. Please try again.",
      });
    }
  }
);

export default router;
