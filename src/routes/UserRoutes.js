
const routes = require("express").Router();
const UserController = require("../Controllers/UserController");
const {
  requireAuth,
  requireRole,
} = require("../middleware/auth.middleware");
const { upload, validateImageSignature } = require("../middleware/upload.middleware");
const validate = require("../middleware/validate.middleware");
const {
  signupSchema,
  loginSchema,
  updateUserSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require("../validations/user.validation");
const {idParamSchema} = require("../validations/common.validation");

const requireSelfOrAdmin = (req, res, next) => {
  if (
    String(req.params.id) !== String(req.user.id) &&
    req.user.role !== "Admin"
  ) {
    return res.status(403).json({
      success: false,
      message: "You are not authorized to access this account",
    });
  }

  next();
};

routes.post(
  "/user",
  validate({body:signupSchema}),
  UserController.SignupUser
);
routes.post(
  "/user/login",
  validate({body:loginSchema}),
  UserController.LoginUser
);
routes.post("/user/refresh-token", UserController.RefreshToken);
routes.post("/user/logout", UserController.LogoutUser);

// Password recovery. Both endpoints are unauthenticated by design: the user
// has no session yet, and the reset token itself is the credential.
routes.post(
  "/user/forgotpassword",
  validate({ body: forgotPasswordSchema }),
  UserController.ForgotPassword,
);

routes.post(
  "/user/resetpassword",
  validate({ body: resetPasswordSchema }),
  UserController.ResetPassword,
);

routes.get(
  "/users",
  requireAuth,
  requireRole("Admin"),
  UserController.GetAllusers
);

routes.get(
  "/user/:id",
  requireAuth,
  requireSelfOrAdmin,
  validate({params: idParamSchema}),
  UserController.GetuserbyId
);

routes.put(
  "/user/:id",
  requireAuth,
  requireSelfOrAdmin,
  validate({ 
    params: idParamSchema,
    body: updateUserSchema 
  }),
  UserController.UpdateUser,
);

routes.delete(
  "/user/:id",
  requireAuth,
  requireRole("Admin"),
  validate({params: idParamSchema}),
  UserController.DeleteUser
);

routes.put(
  "/user/:id/password",
  requireAuth,
  requireSelfOrAdmin,
  validate({
    params: idParamSchema,
    body: changePasswordSchema,
  }),
  UserController.ChangePassword,
);

routes.post(
  "/user/upload-profile/:id",
  requireAuth,
  requireSelfOrAdmin,
  validate({params: idParamSchema}),
  upload.single("profilePic"),
  validateImageSignature,
  UserController.UploadProfilePic
);

const asyncHandler = require("../utiles/response").asyncHandler;
const sendSuccess = require("../utiles/response").sendSuccess;
const UserModel = require("../models/UserModel");
const IncomeModel = require("../models/IncomeModel");
const ExpenseModel = require("../models/ExpenseModel");

routes.get(
  "/adminreport",
  requireAuth,
  requireRole("Admin"),
  asyncHandler(async (req, res) => {
    const [totalUsers, activeUsers, incomeAgg, expenseAgg] = await Promise.all([
      UserModel.countDocuments(),
      UserModel.countDocuments({ is_active: { $ne: false } }),
      IncomeModel.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }]),
      ExpenseModel.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }]),
    ]);

    const totalIncome = incomeAgg?.[0]?.total || 0;
    const totalExpense = expenseAgg?.[0]?.total || 0;

    let mostActiveUser = "N/A";
    try {
      const counts = await ExpenseModel.aggregate([
        { $group: { _id: "$userID", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 1 },
      ]);
      if (counts.length && counts[0]._id) {
        const user = await UserModel.findById(counts[0]._id)
          .select("name")
          .lean();
        if (user?.name) mostActiveUser = user.name;
      }
    } catch {
      mostActiveUser = "N/A";
    }

    return sendSuccess(res, 200, "Admin report fetched successfully", {
      totalUsers,
      activeUsers,
      deactivatedUsers: totalUsers - activeUsers,
      totalIncome,
      totalExpense,
      mostActiveUser,
      categoryDistribution: [],
    });
  }),
);

module.exports = routes;
