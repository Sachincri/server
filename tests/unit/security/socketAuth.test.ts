import jwt from "jsonwebtoken";
import User from "../../../src/models/User.model";
import authService from "../../../src/services/auth.Service";
import { authenticateSocket, extractSocketToken } from "../../../src/config/socket";
import { isOriginAllowed } from "../../../src/utils/cors";

jest.mock("../../../src/models/User.model", () => ({
    __esModule: true,
    default: {
        findById: jest.fn(),
    },
}));

describe("Socket.IO authentication and CORS", () => {
    const originalEnv = process.env;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = {
            ...originalEnv,
            JWT_SECRET: "unit-test-socket-secret-32-chars!!",
            JWT_EXPIRE: "15m",
            JWT_REFRESH_SECRET: "unit-test-refresh-secret-32-chars",
            JWT_REFRESH_EXPIRE: "7d",
        };
    });

    afterAll(() => {
        process.env = originalEnv;
    });

    describe("extractSocketToken", () => {
        it("extracts raw token and strips optional Bearer prefix from auth.token", () => {
            expect(
                extractSocketToken({
                    handshake: { auth: { token: "raw-jwt-123" }, headers: {} } as any,
                })
            ).toBe("raw-jwt-123");

            expect(
                extractSocketToken({
                    handshake: { auth: { token: "Bearer prefixed-jwt-456" }, headers: {} } as any,
                })
            ).toBe("prefixed-jwt-456");
        });

        it("extracts token from Authorization header and cookies (jwt / auth-token)", () => {
            expect(
                extractSocketToken({
                    handshake: {
                        auth: {},
                        headers: { authorization: "Bearer header-jwt-789" },
                    } as any,
                })
            ).toBe("header-jwt-789");

            expect(
                extractSocketToken({
                    handshake: {
                        auth: {},
                        headers: { cookie: "foo=bar; jwt=cookie%2Djwt%2D111; theme=dark" },
                    } as any,
                })
            ).toBe("cookie-jwt-111");

            expect(
                extractSocketToken({
                    handshake: {
                        auth: {},
                        headers: { cookie: "auth-token=alt-cookie-222" },
                    } as any,
                })
            ).toBe("alt-cookie-222");
        });

        it("prioritizes auth.token over Authorization header and cookies", () => {
            expect(
                extractSocketToken({
                    handshake: {
                        auth: { token: "auth-wins" },
                        headers: {
                            authorization: "Bearer header-loses",
                            cookie: "jwt=cookie-loses",
                        },
                    } as any,
                })
            ).toBe("auth-wins");
        });

        it("returns undefined when no token is present", () => {
            expect(
                extractSocketToken({
                    handshake: { auth: {}, headers: {} } as any,
                })
            ).toBeUndefined();
        });
    });

    describe("authenticateSocket", () => {
        const mockUserQuery = (userDoc: any) => {
            (User.findById as jest.Mock).mockReturnValue({
                select: jest.fn().mockResolvedValue(userDoc),
            });
        };

        it("authenticates a valid purpose-scoped socket token and attaches user data", async () => {
            const token = authService.signSocketToken("user-123");
            mockUserQuery({
                _id: "user-123",
                role: "admin",
                name: "Admin User",
                active: true,
                changedPasswordAfter: jest.fn().mockReturnValue(false),
            });

            const socket: any = {
                handshake: { auth: { token }, headers: {} },
                data: {},
            };
            const next = jest.fn();

            await authenticateSocket(socket, next);

            expect(next).toHaveBeenCalledWith();
            expect(socket.data.user).toEqual({
                id: "user-123",
                role: "admin",
                name: "Admin User",
            });
        });

        it("authenticates standard access JWTs without explicit purpose claim", async () => {
            const token = jwt.sign({ id: "user-456" }, process.env.JWT_SECRET as string, {
                expiresIn: "1h",
            });
            mockUserQuery({
                _id: "user-456",
                role: "user",
                name: "Customer",
                active: true,
                changedPasswordAfter: jest.fn().mockReturnValue(false),
            });

            const socket: any = {
                handshake: { auth: { token }, headers: {} },
                data: {},
            };
            const next = jest.fn();

            await authenticateSocket(socket, next);

            expect(next).toHaveBeenCalledWith();
            expect(socket.data.user.id).toBe("user-456");
        });

        it("rejects missing, malformed, wrong-purpose, or inactive-user tokens", async () => {
            const cases: Array<() => { handshake: any; user?: any }> = [
                () => ({ handshake: { auth: {}, headers: {} } }),
                () => ({ handshake: { auth: { token: "not-a-valid-jwt" }, headers: {} } }),
                () => ({
                    handshake: {
                        auth: {
                            token: jwt.sign(
                                { id: "user-1", purpose: "refresh" },
                                process.env.JWT_SECRET as string
                            ),
                        },
                        headers: {},
                    },
                }),
                () => ({
                    handshake: {
                        auth: { token: authService.signSocketToken("inactive-user") },
                        headers: {},
                    },
                    user: {
                        _id: "inactive-user",
                        role: "admin",
                        name: "Inactive",
                        active: false,
                        changedPasswordAfter: jest.fn().mockReturnValue(false),
                    },
                }),
                () => ({
                    handshake: {
                        auth: { token: authService.signSocketToken("pw-changed-user") },
                        headers: {},
                    },
                    user: {
                        _id: "pw-changed-user",
                        role: "admin",
                        name: "Changed PW",
                        active: true,
                        changedPasswordAfter: jest.fn().mockReturnValue(true),
                    },
                }),
            ];

            for (const buildCase of cases) {
                const { handshake, user } = buildCase();
                mockUserQuery(user ?? null);
                const socket: any = { handshake, data: {} };
                const next = jest.fn();

                await authenticateSocket(socket, next);

                expect(next).toHaveBeenCalledTimes(1);
                expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
                expect(next.mock.calls[0][0].message).toBe("Unauthorized socket connection");
            }
        });
    });

    describe("isOriginAllowed", () => {
        it("allows FRONTEND_URL, NEXT_PUBLIC_SITE_URL, ALLOWED_ORIGINS, and known deployment hosts", () => {
            process.env.ALLOWED_ORIGINS = "";
            process.env.FRONTEND_URL = "https://custom-store.example.com/admin";
            process.env.NEXT_PUBLIC_SITE_URL = "https://www.brandshop.in/";

            expect(isOriginAllowed("https://custom-store.example.com")).toBe(true);
            expect(isOriginAllowed("https://www.brandshop.in")).toBe(true);
            expect(isOriginAllowed("https://shop.epixweb.online")).toBe(true);
            expect(isOriginAllowed("https://my-preview.vercel.app")).toBe(true);
            expect(isOriginAllowed("http://localhost:3000")).toBe(true);
            expect(isOriginAllowed("https://evil-attacker.example.net")).toBe(false);
        });
    });
});
