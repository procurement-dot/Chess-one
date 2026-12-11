const prisma = require("../config/database");

async function setUserRole() {
  const email = process.argv[2];
  const role = (process.argv[3] || "ORGANISER").toUpperCase();

  if (!email) {
    console.log("Usage: node src/scripts/set-user-role.js <email> [ROLE]");
    console.log("Available roles: STUDENT, PARENT, COACH, SCHOOL, ORGANISER, ADMIN");
    process.exit(1);
  }

  const validRoles = ["STUDENT", "PARENT", "COACH", "SCHOOL", "ORGANISER", "ADMIN"];
  if (!validRoles.includes(role)) {
    console.error(`❌ Invalid role: "${role}". Must be one of: ${validRoles.join(", ")}`);
    process.exit(1);
  }

  console.log(`Updating role for ${email} to ${role}...`);

  const user = await prisma.user.update({
    where: { email: email.toLowerCase().trim() },
    data: { role },
    select: { id: true, name: true, email: true, role: true },
  });

  console.log(`✅ Success! User updated:`);
  console.table([user]);
}

setUserRole()
  .catch((err) => {
    console.error("❌ Error updating user role:", err);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
