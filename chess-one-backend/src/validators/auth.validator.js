const { z } = require("zod");

const googleAuthSchema = z.object({
  idToken: z
    .string({ required_error: "idToken is required" })
    .min(1, "idToken cannot be empty"),
  name: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
});

const registerOrganizerSchema = z.object({
  name: z
    .string({ required_error: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(80, "Name must be at most 80 characters"),
  email: z
    .string({ required_error: "Email is required" })
    .trim()
    .toLowerCase()
    .email("Please enter a valid email address")
    .max(160),
  password: z
    .string({ required_error: "Password is required" })
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
});

const loginPasswordSchema = z.object({
  email: z
    .string({ required_error: "Email is required" })
    .trim()
    .toLowerCase()
    .email("Please enter a valid email address")
    .max(160),
  password: z
    .string({ required_error: "Password is required" })
    .min(1, "Password is required")
    .max(128),
});

function validate(schema) {
  return (req, res, next) => {
    try {
      req.validatedBody = schema.parse(req.body);
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = {
  googleAuthSchema,
  registerOrganizerSchema,
  loginPasswordSchema,
  validate,
};
