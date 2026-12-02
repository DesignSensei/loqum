// controllers/adminController.js

const AdminDashboardService = require(
  "../services/adminDashboardService"
);

exports.getDashboard = async (req, res, next) => {
  res.set(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, private"
  );
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");

  try {
    const dashboard = await AdminDashboardService.getDashboard({
      adminUserId: req.user?._id,
    });

    return res.render("admin/dashboard/index", {
      layout: "layouts/app-layout",
      title: "Dashboard",
      breadcrumbs: [
        { label: "Home", url: "/admin/dashboard" },
        { label: "Dashboard", url: null },
      ],
      dashboard,
    });
  } catch (error) {
    return next(error);
  }
};
