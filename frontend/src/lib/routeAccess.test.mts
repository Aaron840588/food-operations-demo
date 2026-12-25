import test from "node:test";
import assert from "node:assert/strict";
import {
  OWNER_HOME_PATH,
  STAFF_HOME_PATH,
  isPublicRoute,
  getAuthenticatedHomePath,
  isRouteAllowedForRole,
  getRoleRouteRedirect,
} from "./routeAccess.ts";

test("identifies public routes correctly", () => {
  assert.equal(isPublicRoute("/login"), true);
  assert.equal(isPublicRoute("/preorder"), true);
  assert.equal(isPublicRoute("/preorder/default"), true);
  assert.equal(isPublicRoute("/preorder/custom-token"), true);

  assert.equal(isPublicRoute("/"), false);
  assert.equal(isPublicRoute("/inventory"), false);
  assert.equal(isPublicRoute("/market-events"), false);
  assert.equal(isPublicRoute("/preorders"), false);
  assert.equal(isPublicRoute("/tasks"), false);
  assert.equal(isPublicRoute("/timesheets"), false);
});

test("authenticated home path maps role to respective landing", () => {
  assert.equal(getAuthenticatedHomePath("owner"), OWNER_HOME_PATH);
  assert.equal(getAuthenticatedHomePath("staff"), STAFF_HOME_PATH);
  assert.equal(getAuthenticatedHomePath(null), STAFF_HOME_PATH);
  assert.equal(getAuthenticatedHomePath(undefined), STAFF_HOME_PATH);
});

test("owner has access to all operational, analytical, financial and administrative routes", () => {
  const routes = [
    "/",
    "/analytics",
    "/books",
    "/consignment",
    "/inventory",
    "/market-events",
    "/planner",
    "/preorders",
    "/recipes",
    "/resellers",
    "/settings",
    "/tasks",
    "/timesheets",
  ];

  for (const route of routes) {
    assert.equal(isRouteAllowedForRole("owner", route), true, `Owner should access ${route}`);
    assert.equal(getRoleRouteRedirect("owner", route), null, `Owner redirect for ${route} should be null`);
  }
});

test("staff has access to operations: market events, inventory, preorders, tasks, and timesheets", () => {
  const allowedStaffRoutes = [
    "/market-events",
    "/inventory",
    "/preorders",
    "/tasks",
    "/timesheets",
  ];

  for (const route of allowedStaffRoutes) {
    assert.equal(isRouteAllowedForRole("staff", route), true, `Staff should access ${route}`);
    assert.equal(getRoleRouteRedirect("staff", route), null, `Staff redirect for ${route} should be null`);
  }
});

test("staff is blocked and redirected to /market-events from owner-only financial and management routes", () => {
  const forbiddenStaffRoutes = [
    "/",
    "/analytics",
    "/books",
    "/consignment",
    "/resellers",
    "/recipes",
    "/settings",
    "/planner",
  ];

  for (const route of forbiddenStaffRoutes) {
    assert.equal(isRouteAllowedForRole("staff", route), false, `Staff should not access ${route}`);
    assert.equal(getRoleRouteRedirect("staff", route), STAFF_HOME_PATH, `Staff should be redirected to ${STAFF_HOME_PATH} from ${route}`);
  }
});

test("unauthenticated and unrecognized roles have no route permissions", () => {
  assert.equal(isRouteAllowedForRole(null, "/inventory"), false);
  assert.equal(isRouteAllowedForRole(undefined, "/inventory"), false);
  assert.equal(isRouteAllowedForRole("guest", "/inventory"), false);
  assert.equal(getRoleRouteRedirect(null, "/inventory"), STAFF_HOME_PATH);
});
