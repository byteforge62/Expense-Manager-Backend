const request = require("supertest");

const app = require("../../app");

jest.setTimeout(60000);

// Split group API: membership, split validation, the simplified plan,
// settlements and the optional personal-expense mirror.

let server;

const signupAndLogin = async (name) => {
  const email = `split_${name}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}@mail.com`;

  const signup = await request(server).post("/api/user").send({
    name,
    email,
    password: "Password123",
  });

  expect(signup.statusCode).toBe(201);

  const login = await request(server)
    .post("/api/user/login")
    .send({ email, password: "Password123" });

  expect(login.statusCode).toBe(200);

  return {
    id: signup.body.data._id,
    token: login.body.data.token,
  };
};

describe("Split groups API", () => {
  let owner;
  let friend;
  let stranger;
  let groupId;
  let inviteCode;

  const auth = (token) => (req) => req.set("Authorization", `Bearer ${token}`);

  beforeAll(async () => {
    // Listen once and hand the server to supertest: a fresh listen(0) inside
    // a Jest hook can still be unbound when supertest reads its address.
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));

    owner = await signupAndLogin("Owner");
    friend = await signupAndLogin("Friend");
    stranger = await signupAndLogin("Stranger");
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("requires authentication", async () => {
    expect((await request(server).get("/api/split-groups")).statusCode).toBe(401);
    expect((await request(server).post("/api/split-groups").send({ name: "X" })).statusCode).toBe(401);
  });

  test("creates a group with an invite code", async () => {
    const response = await auth(owner.token)(
      request(server).post("/api/split-groups"),
    ).send({ name: "Goa Trip", description: "December" });

    expect(response.statusCode).toBe(201);
    expect(response.body.data.name).toBe("Goa Trip");
    expect(response.body.data.inviteCode).toMatch(/^[A-Z2-9]{8}$/);
    expect(response.body.data.members).toHaveLength(1);

    groupId = response.body.data._id;
    inviteCode = response.body.data.inviteCode;
  });

  test("joins with the invite code and lists the group", async () => {
    const join = await auth(friend.token)(
      request(server).post(`/api/split-groups/join/${inviteCode}`),
    );

    expect(join.statusCode).toBe(200);
    expect(join.body.data.members).toHaveLength(2);

    const list = await auth(friend.token)(request(server).get("/api/split-groups"));

    expect(list.statusCode).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].memberCount).toBe(2);
  });

  test("hides the group from a non-member", async () => {
    const response = await auth(stranger.token)(
      request(server).get(`/api/split-groups/${groupId}`),
    );

    expect(response.statusCode).toBe(404);
  });

  test("splits a bill equally and returns the minimum payment plan", async () => {
    const created = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/expenses`),
    ).send({
      title: "Dinner",
      category: "Food",
      totalAmount: 300,
      paidBy: owner.id,
      splitType: "EQUAL",
    });

    expect(created.statusCode).toBe(201);
    expect(created.body.data.splits).toHaveLength(2);
    expect(created.body.data.splits.map((split) => split.owedAmount).sort()).toEqual([
      150, 150,
    ]);

    const detail = await auth(friend.token)(
      request(server).get(`/api/split-groups/${groupId}`),
    );

    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.myBalance).toBe(-150);
    expect(detail.body.data.settlementPlan).toEqual([
      expect.objectContaining({
        fromUser: friend.id,
        toUser: owner.id,
        amount: 150,
      }),
    ]);
  });

  test("rejects exact splits that do not add up", async () => {
    const response = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/expenses`),
    ).send({
      title: "Petrol",
      totalAmount: 500,
      paidBy: owner.id,
      splitType: "EXACT",
      splits: [
        { userId: owner.id, owedAmount: 100 },
        { userId: friend.id, owedAmount: 300 },
      ],
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(response.body.errors)).toMatch(/add up to the total/i);
  });

  test("rejects percentages that do not add up to 100", async () => {
    const response = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/expenses`),
    ).send({
      title: "Cab",
      totalAmount: 200,
      paidBy: owner.id,
      splitType: "PERCENTAGE",
      splits: [
        { userId: owner.id, percentage: 40 },
        { userId: friend.id, percentage: 40 },
      ],
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(response.body.errors)).toMatch(/add up to 100/i);
  });

  test("accepts a valid percentage split", async () => {
    const response = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/expenses`),
    ).send({
      title: "Cab",
      totalAmount: 200,
      paidBy: owner.id,
      splitType: "PERCENTAGE",
      splits: [
        { userId: owner.id, percentage: 25 },
        { userId: friend.id, percentage: 75 },
      ],
    });

    expect(response.statusCode).toBe(201);
    expect(response.body.data.splits.map((split) => split.owedAmount).sort()).toEqual([
      150, 50,
    ]);
  });

  test("records a settlement and clears the plan", async () => {
    const detailBefore = await auth(friend.token)(
      request(server).get(`/api/split-groups/${groupId}`),
    );

    const owed = detailBefore.body.data.myBalance * -1;

    const settle = await auth(friend.token)(
      request(server).post(`/api/split-groups/${groupId}/settle`),
    ).send({
      fromUserId: friend.id,
      toUserId: owner.id,
      amount: owed,
      paymentMode: "UPI",
    });

    expect(settle.statusCode).toBe(201);

    const detail = await auth(friend.token)(
      request(server).get(`/api/split-groups/${groupId}`),
    );

    expect(detail.body.data.myBalance).toBe(0);
    expect(detail.body.data.settlementPlan).toEqual([]);
  });

  test("mirrors the payer's share into personal expenses when asked", async () => {
    const created = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/expenses`),
    ).send({
      title: "Groceries",
      totalAmount: 400,
      paidBy: owner.id,
      splitType: "EQUAL",
      syncToPersonal: true,
    });

    expect(created.statusCode).toBe(201);
    expect(created.body.data.personalExpenseId).toBeTruthy();

    const expenses = await auth(owner.token)(request(server).get("/api/expenses/me"));
    const mirrored = expenses.body.data.find((expense) =>
      String(expense.description || "").includes("group share"),
    );

    expect(mirrored).toBeTruthy();
    expect(mirrored.amount).toBe(200);

    const removed = await auth(owner.token)(
      request(server).delete(`/api/split-groups/${groupId}/expenses/${created.body.data._id}`),
    );

    expect(removed.statusCode).toBe(200);

    const after = await auth(owner.token)(request(server).get("/api/expenses/me"));
    expect(
      after.body.data.some((expense) =>
        String(expense.description || "").includes("group share"),
      ),
    ).toBe(false);
  });

  test("rejects a settlement between the same member", async () => {
    const response = await auth(owner.token)(
      request(server).post(`/api/split-groups/${groupId}/settle`),
    ).send({
      fromUserId: owner.id,
      toUserId: owner.id,
      amount: 10,
    });

    expect(response.statusCode).toBe(400);
  });
});
