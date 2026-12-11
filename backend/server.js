const express = require("express");
const path = require("path");
const sql = require("mssql");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const multer = require("multer");
const fs = require("fs");

require("dotenv").config();
const config = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    server: process.env.DB_SERVER,
    database: process.env.DB_NAME,
    port: Number(process.env.DB_PORT),
    options: {
        encrypt: false,
        trustServerCertificate: true
    }
};

// PAYMENT PROOF UPLOAD FOLDER
const uploadFolder = path.join(__dirname, "uploads");

if (!fs.existsSync(uploadFolder)) {
    fs.mkdirSync(uploadFolder, { recursive: true });
}

// MULTER PAYMENT PROOF STORAGE
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadFolder);
    },

    filename: (req, file, cb) => {
        const uniqueName =
            Date.now() + "-" +
            require("crypto").randomBytes(8).toString("hex") +
            path.extname(file.originalname).toLowerCase();

        cb(null, uniqueName);
    }
});

// ACCEPT IMAGE FILES ONLY
const upload = multer({
    storage: storage,
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error("Only JPG, PNG, and WEBP images are allowed."));
        }
    }
});

const app = express();

app.use(cors());
app.use(express.json());

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        maxAge: 1000 * 60 * 60 * 2
    }
}));

// PROTECT ADMIN DASHBOARD PAGE
app.get("/admin.html", (req, res) => {
    if (!req.session || !req.session.isAdmin) {
        return res.redirect("/login.html");
    }

    res.sendFile(path.join(__dirname, "..", "FLUX-main", "admin.html"));
});

// OPEN WELCOME PAGE FIRST
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "FLUX-main", "welcome.html"));
});

// SERVE PUBLIC WEBSITE FILES
app.use(express.static(path.join(__dirname, "..", "FLUX-main")));

// ADMIN ACCESS PROTECTION

function requireAdmin(req, res, next) {
    if (req.session && req.session.isAdmin) {
        return next();
    }

    return res.status(401).json({
        message: "Unauthorized. Admin login required."
    });
}

// TEST CONNECTION
app.get("/api/test", async (req, res) => {
    try {
        const result = await sql.query("SELECT DB_NAME() AS DatabaseName");
        res.json(result.recordset[0]);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// GET MENU
app.get("/api/menu", async (req, res) => {
    try {
        const result = await sql.query(
            "SELECT * FROM Menu WHERE Availability = 'Available'"
        );

        res.json(result.recordset);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


// GET EMPLOYEES - ADMIN ONLY

app.get("/api/employees", requireAdmin, async (req, res) => {
    try {
        const result = await sql.query(`
           SELECT
    EmployeeID,
    EmployeeName,
    Position,
    ContactNumber,
    Email,
    Status
FROM dbo.Employee
            WHERE Status = 'Active'
            ORDER BY EmployeeName
        `);

        res.json(result.recordset);

    } catch (error) {
        console.error("Get employees error:", error);

        res.status(500).json({
            message: "Unable to load employees."
        });
    }
});


    // GET RESERVATIONS
    // PUBLIC TABLE AVAILABILITY CHECK
    app.get("/api/reservations/availability", async (req, res) => {
        try {
            const date = req.query.date;

            if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                return res.status(400).json({
                    message: "A valid reservation date is required."
                });
            }

            const parsedDate = new Date(date + "T00:00:00.000Z");

            if (
                isNaN(parsedDate.getTime()) ||
                parsedDate.toISOString().slice(0, 10) !== date
            ) {
                return res.status(400).json({
                    message: "Invalid reservation date."
                });
            }

            const result = await new sql.Request()
                .input("ReservationDate", sql.Date, parsedDate)
                .query(`
                    SELECT TableCode, ReservationDate, ReservationTime, Status
                    FROM Reservation
                    WHERE ReservationDate = @ReservationDate
                    AND Status <> 'Cancelled'
                `);

            res.json(result.recordset);

        } catch (error) {
            console.error("Availability error:", error);
            res.status(500).json({
                message: "Unable to check table availability."
            });
        }
    });

   
app.get("/api/reservations", requireAdmin, async (req, res) => {
    try {
       
        const result = await sql.query(`
            SELECT
                r.*,
                e.EmployeeName,
                f.DisplayName AS TableDisplayName,
                CONVERT(VARCHAR(8), r.ReservationTime, 108) AS ReservationTimeText
          FROM Reservation r
LEFT JOIN Employee e
    ON r.EmployeeID = e.EmployeeID
LEFT JOIN dbo.FloorPlanItem f
    ON f.TableCode = r.TableCode
            ORDER BY r.ReservationID DESC
        `);

        const reservations = result.recordset.map(r => ({
            ...r,
            ReservationTime: r.ReservationTimeText
        }));

        res.json(reservations);

    } catch (error) {
        console.error("Get reservations error:", error);

        res.status(500).json({
            error: error.message
        });
    }
});


    // VIEW PAYMENT SCREENSHOT - ADMIN ONLY
    app.get(
        "/api/reservations/:referenceNo/payment-proof",
        requireAdmin,
        async (req, res) => {
            try {
                const result = await new sql.Request()
                    .input("ReferenceNo", sql.VarChar(20), req.params.referenceNo)
                    .query(`
                        SELECT PaymentProofPath
                        FROM dbo.Reservation
                        WHERE ReferenceNo = @ReferenceNo
                    `);

                if (result.recordset.length === 0 ||
                    !result.recordset[0].PaymentProofPath) {
                    return res.status(404).json({
                        message: "Payment screenshot not found."
                    });
                }

                const filename = path.basename(
                    result.recordset[0].PaymentProofPath
                );

                const filePath = path.join(uploadFolder, filename);

                if (!fs.existsSync(filePath)) {
                    return res.status(404).json({
                        message: "Payment screenshot file is missing."
                    });
                }

                res.sendFile(filePath);

            } catch (error) {
                console.error("Payment proof viewing error:", error);
                res.status(500).json({
                    message: "Unable to open payment screenshot."
                });
            }
        }
    );


    // VERIFY GCASH PAYMENT - ADMIN ONLY
    app.post(
        "/api/reservations/:referenceNo/verify-payment",
        requireAdmin,
        async (req, res) => {
            try {
                const result = await new sql.Request()
                    .input("ReferenceNo", sql.VarChar(20), req.params.referenceNo)
                    .query(`
                        UPDATE dbo.Reservation
                        SET
                            PaymentStatus = 'Verified',
                            Status = 'Confirmed',
                            PaymentVerifiedAt = SYSDATETIME()
                        WHERE
                            ReferenceNo = @ReferenceNo
                            AND Status = 'Pending Payment'
                            AND PaymentStatus = 'Submitted'
                    `);

                if (result.rowsAffected[0] === 0) {
                    return res.status(409).json({
                        message: "Payment cannot be verified. Check its current status."
                    });
                }

                res.json({
                    success: true,
                    message: "Payment verified. Reservation confirmed."
                });

            } catch (error) {
                console.error("Payment verification error:", error);
                res.status(500).json({
                    message: "Unable to verify payment."
                });
            }
        }
    );


    // REJECT GCASH PAYMENT - ADMIN ONLY
    app.post(
        "/api/reservations/:referenceNo/reject-payment",
        requireAdmin,
        async (req, res) => {
            try {
                const result = await new sql.Request()
                    .input("ReferenceNo", sql.VarChar(20), req.params.referenceNo)
                    .query(`
                        UPDATE dbo.Reservation
                        SET
                            PaymentStatus = 'Rejected',
                            Status = 'Cancelled'
                        WHERE
                            ReferenceNo = @ReferenceNo
                            AND Status = 'Pending Payment'
                            AND PaymentStatus = 'Submitted'
                    `);

                if (result.rowsAffected[0] === 0) {
                    return res.status(409).json({
                        message: "Payment cannot be rejected. Check its current status."
                    });
                }

                res.json({
                    success: true,
                    message: "Payment rejected. Reservation cancelled."
                });

            } catch (error) {
                console.error("Payment rejection error:", error);
                res.status(500).json({
                    message: "Unable to reject payment."
                });
            }
        }
    );


/* ================================
   MENU MANAGEMENT
================================ */

// ADD MENU ITEM
app.post("/api/menu", requireAdmin, async (req, res) => {
    try {
        const { itemName, description, category, price } = req.body;

        if (!itemName || !category || price === undefined || !Number.isFinite(Number(price)) || Number(price) < 0) {
            return res.status(400).json({ message: "Please provide a valid name, category, and price." });
        }

        const result = await new sql.Request()
            .input("ItemName", sql.VarChar(100), itemName)
            .input("Description", sql.VarChar(255), description || "")
            .input("Category", sql.VarChar(50), category)
            .input("Price", sql.Decimal(10, 2), Number(price))
            .query(`
                INSERT INTO Menu (ItemName, Description, Category, Price, Availability)
                OUTPUT INSERTED.*
                VALUES (@ItemName, @Description, @Category, @Price, 'Available')
            `);

        res.status(201).json({
            message: "Menu item added successfully!",
            item: result.recordset[0]
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// EDIT MENU ITEM
app.put("/api/menu/:id", requireAdmin, async (req, res) => {
    try {
        const { itemName, description, category, price, availability } = req.body;
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1 || !itemName || !category || price === undefined || !Number.isFinite(Number(price)) || Number(price) < 0) {
            return res.status(400).json({ message: "Invalid menu item details." });
        }

        const result = await new sql.Request()
            .input("MenuID", sql.Int, id)
            .input("ItemName", sql.VarChar(100), itemName)
            .input("Description", sql.VarChar(255), description || "")
            .input("Category", sql.VarChar(50), category)
            .input("Price", sql.Decimal(10, 2), Number(price))
            .input("Availability", sql.VarChar(20), availability || "Available")
            .query(`
                UPDATE Menu
                SET ItemName = @ItemName,
                    Description = @Description,
                    Category = @Category,
                    Price = @Price,
                    Availability = @Availability
                WHERE MenuID = @MenuID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({ message: "Menu item not found." });
        }

        res.json({ message: "Menu item updated successfully!" });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// DELETE MENU ITEM
app.delete("/api/menu/:id", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ message: "Invalid menu item ID." });
        }

        const result = await new sql.Request()
            .input("MenuID", sql.Int, id)
            .query(`
                DELETE FROM Menu WHERE MenuID = @MenuID;
                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({ message: "Menu item not found." });
        }

        res.json({ message: "Menu item deleted successfully!" });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


/* ================================
   PROMO MANAGEMENT
================================ */

// GET ALL PROMOS
app.get("/api/promos", async (req, res) => {
    try {
        const result = await new sql.Request().query(`
            SELECT * FROM Promo
            ORDER BY PromoID DESC
        `);

        res.json(result.recordset);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ADD PROMO
app.post("/api/promos", requireAdmin, async (req, res) => {
    try {
        const { promoTitle, description, promoValue, promoTag } = req.body;

        if (!promoTitle) {
            return res.status(400).json({ message: "Promo title is required." });
        }

        const result = await new sql.Request()
            .input("PromoTitle", sql.NVarChar(100), promoTitle)
            .input("Description", sql.NVarChar(500), description || "")
            .input("PromoValue", sql.NVarChar(100), promoValue || "")
            .input("PromoTag", sql.NVarChar(50), promoTag || "")
            .query(`
                INSERT INTO Promo (PromoTitle, Description, PromoValue, PromoTag)
                OUTPUT INSERTED.*
                VALUES (@PromoTitle, @Description, @PromoValue, @PromoTag)
            `);

        res.status(201).json({
            message: "Promo added successfully!",
            promo: result.recordset[0]
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// EDIT PROMO
app.put("/api/promos/:id", requireAdmin, async (req, res) => {
    try {
        const { promoTitle, description, promoValue, promoTag, status } = req.body;
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1 || !promoTitle) {
            return res.status(400).json({ message: "Invalid promo details." });
        }

        const result = await new sql.Request()
            .input("PromoID", sql.Int, id)
            .input("PromoTitle", sql.NVarChar(100), promoTitle)
            .input("Description", sql.NVarChar(500), description || "")
            .input("PromoValue", sql.NVarChar(100), promoValue || "")
            .input("PromoTag", sql.NVarChar(50), promoTag || "")
            .input("Status", sql.NVarChar(20), status || "Active")
            .query(`
                UPDATE Promo
                SET PromoTitle = @PromoTitle,
                    Description = @Description,
                    PromoValue = @PromoValue,
                    PromoTag = @PromoTag,
                    Status = @Status
                WHERE PromoID = @PromoID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({ message: "Promo not found." });
        }

        res.json({ message: "Promo updated successfully!" });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// DELETE PROMO
app.delete("/api/promos/:id", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ message: "Invalid promo ID." });
        }

        const result = await new sql.Request()
            .input("PromoID", sql.Int, id)
            .query(`
                DELETE FROM Promo WHERE PromoID = @PromoID;
                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({ message: "Promo not found." });
        }

        res.json({ message: "Promo deleted successfully!" });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


/* ================================
   PERFORMER MANAGEMENT
================================ */

// GET ALL PERFORMERS
app.get("/api/performers", async (req, res) => {
    try {
        const result = await new sql.Request().query(`
            SELECT * FROM Performer
            ORDER BY PerformerID DESC
        `);

        res.json(result.recordset);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ADD PERFORMER
app.post("/api/performers", requireAdmin, async (req, res) => {
    try {
        const { performerName, genre, performanceTime } = req.body;

        if (!performerName) {
            return res.status(400).json({
                message: "Performer name is required."
            });
        }

        const result = await new sql.Request()
            .input("PerformerName", sql.NVarChar(100), performerName)
            .input("Genre", sql.NVarChar(100), genre || "")
            .input("PerformanceTime", sql.NVarChar(50), performanceTime || "")
            .query(`
                INSERT INTO Performer
                    (PerformerName, Genre, PerformanceTime)
                OUTPUT INSERTED.*
                VALUES
                    (@PerformerName, @Genre, @PerformanceTime)
            `);

        res.status(201).json({
            message: "Performer added successfully!",
            performer: result.recordset[0]
        });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// EDIT PERFORMER
app.put("/api/performers/:id", requireAdmin, async (req, res) => {
    try {
        const { performerName, genre, performanceTime, status } = req.body;
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1 || !performerName) {
            return res.status(400).json({
                message: "Invalid performer details."
            });
        }

        const result = await new sql.Request()
            .input("PerformerID", sql.Int, id)
            .input("PerformerName", sql.NVarChar(100), performerName)
            .input("Genre", sql.NVarChar(100), genre || "")
            .input("PerformanceTime", sql.NVarChar(50), performanceTime || "")
            .input("Status", sql.NVarChar(20), status || "Active")
            .query(`
                UPDATE Performer
                SET PerformerName = @PerformerName,
                    Genre = @Genre,
                    PerformanceTime = @PerformanceTime,
                    Status = @Status
                WHERE PerformerID = @PerformerID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({
                message: "Performer not found."
            });
        }

        res.json({ message: "Performer updated successfully!" });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// DELETE PERFORMER
app.delete("/api/performers/:id", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({
                message: "Invalid performer ID."
            });
        }

        const result = await new sql.Request()
            .input("PerformerID", sql.Int, id)
            .query(`
                DELETE FROM Performer
                WHERE PerformerID = @PerformerID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({
                message: "Performer not found."
            });
        }

        res.json({ message: "Performer deleted successfully!" });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


// EVENTS API

// GET ALL EVENTS
app.get("/api/events", async (req, res) => {
    try {
        const result = await new sql.Request().query(`
            SELECT * FROM dbo.Event
            ORDER BY EventDate ASC
        `);

        res.json(result.recordset);
    } catch (error) {
        console.error("Get events error:", error);
        res.status(500).json({ message: "Unable to load events." });
    }
});



 // ADD EVENT
app.post("/api/events", requireAdmin, async (req, res) => {
    try {
        const {
            eventTitle,
            eventDescription,
            eventDate,
            eventTime,
            eventLocation
        } = req.body;

        if (!eventTitle || !eventDate) {
            return res.status(400).json({
                message: "Event title and date are required."
            });
        }

        // Get today's date in Philippine local time
        const now = new Date();
        const today = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Manila",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).format(now);
        
console.log("EVENT DATE RECEIVED:", JSON.stringify(eventDate));
console.log("EVENT DATE TYPE:", typeof eventDate);

        // Validate event date
        if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
            return res.status(400).json({
                message: "Please enter a valid event date."
            });
        }

        const dateParts = eventDate.split("-").map(Number);
        const checkDate = new Date(Date.UTC(
            dateParts[0],
            dateParts[1] - 1,
            dateParts[2]
        ));

        if (checkDate.toISOString().slice(0, 10) !== eventDate) {
            return res.status(400).json({
                message: "Please enter a valid event date."
            });
        }

        // Prevent past dates
        if (eventDate < today) {
            return res.status(400).json({
                message: "Past event dates are not allowed."
            });
        }

        const result = await new sql.Request()
            .input("title", sql.NVarChar(150), eventTitle)
            .input("description", sql.NVarChar(500), eventDescription)
            .input("date", sql.Date, eventDate)
            .input("time", sql.VarChar(8), eventTime || null)
            .input("location", sql.NVarChar(150), eventLocation || null)
            .query(`
                INSERT INTO dbo.Event
                (EventTitle, EventDescription, EventDate, EventTime, EventLocation)
                OUTPUT INSERTED.*
                VALUES (@title, @description, @date, @time, @location)
            `);

        res.status(201).json(result.recordset[0]);

    } catch (error) {
        console.error("Add event error:", error);
        res.status(500).json({
            message: "Unable to add event."
        });
    }
});


// EDIT EVENT
app.put("/api/events/:id", requireAdmin, async (req, res) => {
    try {
        const {
            eventTitle,
            eventDescription,
            eventDate,
            eventTime,
            eventLocation,
            status
        } = req.body;

        if (!eventTitle || !eventDate) {
            return res.status(400).json({
                message: "Event title and date are required."
            });
        }

        // Get today's date
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, "0");
        const day = String(now.getDate()).padStart(2, "0");

        const today = `${year}-${month}-${day}`;

        // Validate event date without timezone conversion
        const dateParts = String(eventDate).split("-").map(Number);

        if (
            dateParts.length !== 3 ||
            !/^\d{4}-\d{2}-\d{2}$/.test(String(eventDate)) ||
            dateParts[0] < 1 ||
            dateParts[1] < 1 || dateParts[1] > 12 ||
            dateParts[2] < 1 || dateParts[2] > 31
        ) {
            return res.status(400).json({
                message: "Please enter a valid event date."
            });
        }

        const checkDate = new Date(
            dateParts[0],
            dateParts[1] - 1,
            dateParts[2]
        );

        if (
            checkDate.getFullYear() !== dateParts[0] ||
            checkDate.getMonth() !== dateParts[1] - 1 ||
            checkDate.getDate() !== dateParts[2]
        ) {
            return res.status(400).json({
                message: "Please enter a valid event date."
            });
        }


        // Prevent past dates
        if (eventDate < today) {
            return res.status(400).json({
                message: "Past event dates are not allowed."
            });
        }

        const result = await new sql.Request()
            .input("id", sql.Int, req.params.id)
            .input("title", sql.NVarChar(150), eventTitle)
            .input("description", sql.NVarChar(500), eventDescription)
            .input("date", sql.Date, eventDate)
            .input("time", sql.VarChar(8), eventTime || null)
            .input("location", sql.NVarChar(150), eventLocation || null)
            .input("status", sql.NVarChar(20), status || "Active")
            .query(`
                UPDATE dbo.Event
                SET EventTitle = @title,
                    EventDescription = @description,
                    EventDate = @date,
                    EventTime = @time,
                    EventLocation = @location,
                    Status = @status
                OUTPUT INSERTED.*
                WHERE EventID = @id
            `);

        if (!result.recordset.length) {
            return res.status(404).json({
                message: "Event not found."
            });
        }

        res.json(result.recordset[0]);

    } catch (error) {
        console.error("Edit event error:", error);
        res.status(500).json({
            message: "Unable to update event."
        });
    }
});

// DELETE EVENT
app.delete("/api/events/:id", requireAdmin, async (req, res) => {
    try {
        const result = await new sql.Request()
            .input("id", sql.Int, req.params.id)
            .query(`
                DELETE FROM dbo.Event
                WHERE EventID = @id
            `);

        res.json({ message: "Event deleted successfully." });
    } catch (error) {
        console.error("Delete event error:", error);
        res.status(500).json({ message: "Unable to delete event." });
    }
});

/* ================================
   EMPLOYEE MANAGEMENT
================================ */


// ADD EMPLOYEE
app.post("/api/employees", requireAdmin, async (req, res) => {
    try {
        const {
            employeeName,
            position,
            contactNumber,
            email
        } = req.body;

        if (!employeeName || !position) {
            return res.status(400).json({
                message: "Employee name and position are required."
            });
        }

        const result = await new sql.Request()
            .input("EmployeeName", sql.VarChar(100), employeeName.trim())
            .input("Position", sql.VarChar(50), position.trim())
            .input("ContactNumber", sql.VarChar(20), contactNumber || "")
            .input("Email", sql.VarChar(100), email || "")
            .query(`
                INSERT INTO dbo.Employee
                    (EmployeeName, Position, ContactNumber, Email, Status)
                OUTPUT
                    INSERTED.EmployeeID,
                    INSERTED.EmployeeName,
                    INSERTED.Position,
                    INSERTED.ContactNumber,
                    INSERTED.Email,
                    INSERTED.Status
                VALUES
                    (@EmployeeName, @Position, @ContactNumber, @Email, 'Active')
            `);

        res.status(201).json({
            message: "Employee added successfully!",
            employee: result.recordset[0]
        });

    } catch (error) {
        console.error("Add employee error:", error);

        res.status(500).json({
            message: "Unable to add employee."
        });
    }
});



 // SAVE RESERVATION WITH GCASH DOWNPAYMENT
app.post("/api/reservations", async (req, res) => {
    let transaction;

    try {
        const {
            customerName,
            guestCount,
            tableCode,
            tableType,
            reservationDate,
            reservationTime,
            reservationFee,
            paymentMethod
        } = req.body;

        // CHECK REQUIRED FIELDS
        if (
            typeof customerName !== "string" ||
            !customerName.trim() ||
            !Number.isInteger(Number(guestCount)) ||
            Number(guestCount) < 1 ||
            Number(guestCount) > 12 ||
            !tableCode ||
            !tableType ||
            !reservationDate ||
            !reservationTime ||
            !paymentMethod
        ) {
            return res.status(400).json({
                message: "Please complete all required fields."
            });
        }

        // GCASH ONLY
        if (String(paymentMethod).toLowerCase() !== "gcash") {
            return res.status(400).json({
                message: "GCash is the only accepted payment method."
            });
        }

       // CHECK VALID TABLE FROM DATABASE
const tableCheck = await new sql.Request()
    .input("TableCode", sql.NVarChar(30), tableCode)
    .query(`
        SELECT TableCode
        FROM dbo.FloorPlanItem
        WHERE TableCode = @TableCode
          AND IsActive = 1
    `);

if (tableCheck.recordset.length === 0) {
    return res.status(400).json({
        message: "Invalid table selected or this table is unavailable."
    });
}

        // VALIDATE DATE
        if (
            typeof reservationDate !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(reservationDate)
        ) {
            return res.status(400).json({
                message: "Invalid reservation date."
            });
        }

        const dateParts = reservationDate.split("-").map(Number);

        const parsedDate = new Date(Date.UTC(
            dateParts[0],
            dateParts[1] - 1,
            dateParts[2]
        ));

        if (
            parsedDate.getUTCFullYear() !== dateParts[0] ||
            parsedDate.getUTCMonth() !== dateParts[1] - 1 ||
            parsedDate.getUTCDate() !== dateParts[2]
        ) {
            return res.status(400).json({
                message: "Invalid reservation date."
            });
        }

        // PREVENT PAST DATES
        const today = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Manila",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).format(new Date());

        if (reservationDate < today) {
            return res.status(400).json({
                message: "You cannot reserve a table for a past date."
            });
        }

        // VALIDATE TIME
        if (
            typeof reservationTime !== "string" ||
            !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(reservationTime)
        ) {
            return res.status(400).json({
                message: "Invalid reservation time."
            });
        }

        // VALIDATE RESERVATION FEE
        const fee = Number(reservationFee);

        if (!Number.isFinite(fee) || fee < 500) {
            return res.status(400).json({
                message: "Invalid reservation fee."
            });
        }

        // GENERATE REFERENCE NUMBER
        const referenceNo = "FLX-" +
            require("crypto")
                .randomBytes(4)
                .toString("hex")
                .toUpperCase();

       // FIXED DOWNPAYMENT
        const downpayment = 500;

        // START TRANSACTION
        transaction = new sql.Transaction();

        await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

        const request = new sql.Request(transaction);

        request.input("TableCode", sql.VarChar(30), tableCode);
        request.input("ReservationDate", sql.Date, parsedDate);
        request.input("ReservationTime", sql.VarChar(8), reservationTime);

        // CHECK TABLE AVAILABILITY
        const existing = await request.query(`
            SELECT ReservationID
            FROM dbo.Reservation WITH (UPDLOCK, HOLDLOCK)
            WHERE TableCode = @TableCode
              AND ReservationDate = @ReservationDate
              AND ISNULL(Status, 'Pending') <> 'Cancelled'
        `);

        if (existing.recordset.length > 0) {
            await transaction.rollback();
            transaction = null;

            return res.status(409).json({
                message: "Sorry! This table is already reserved for that date and time. Please choose another time or table."
            });
        }

        // INSERT RESERVATION
        const insertRequest = new sql.Request(transaction);

        insertRequest.input("ReferenceNo", sql.VarChar(20), referenceNo);
        insertRequest.input("CustomerName", sql.VarChar(100), customerName.trim());
        insertRequest.input("GuestCount", sql.Int, Number(guestCount));
        insertRequest.input("TableCode", sql.VarChar(30), tableCode);
        insertRequest.input("TableType", sql.VarChar(50), tableType);
        insertRequest.input("ReservationDate", sql.Date, parsedDate);
        insertRequest.input("ReservationTime", sql.VarChar(8), reservationTime);
        insertRequest.input("ReservationFee", sql.Decimal(10, 2), fee);
        insertRequest.input("DownpaymentAmount", sql.Decimal(10, 2), downpayment);
       
        const result = await insertRequest.query(`
            INSERT INTO dbo.Reservation
            (
                ReferenceNo,
                CustomerName,
                GuestCount,
                TableCode,
                TableType,
                ReservationDate,
                ReservationTime,
                ReservationFee,
                PaymentMethod,
                Status,
                DownpaymentAmount,
                PaymentStatus,
                PaymentDeadline
            )
            OUTPUT
                INSERTED.ReservationID,
                INSERTED.ReferenceNo,
                INSERTED.DownpaymentAmount,
                INSERTED.PaymentStatus,
                INSERTED.PaymentDeadline,
                INSERTED.Status
            VALUES
            (
                @ReferenceNo,
                @CustomerName,
                @GuestCount,
                @TableCode,
                @TableType,
                @ReservationDate,
                @ReservationTime,
                @ReservationFee,
                'GCash',
                'Pending Payment',
                @DownpaymentAmount,
                'Not Submitted',
                DATEADD(MINUTE, 30, SYSDATETIME())
            )
        `);

        await transaction.commit();
        transaction = null;

        return res.status(201).json({
            message: "Reservation created! Please pay your ₱500 downpayment within 30 minutes.",
            reservation: result.recordset[0]
        });

    } catch (error) {
        if (transaction) {
            try {
                await transaction.rollback();
            } catch (rollbackError) {
                console.error("Rollback error:", rollbackError);
            }
        }

        console.error("Reservation error:", error);

        return res.status(500).json({
            message: "Unable to save reservation. Please try again."
        });
    }
});


// CHECK RESERVATION FOR PAYMENT
app.get("/api/reservations/:referenceNo/payment", async (req, res) => {
    try {
        const referenceNo = req.params.referenceNo;

        const request = new sql.Request();
        request.input("ReferenceNo", sql.VarChar(20), referenceNo);

        const result = await request.query(`
            SELECT
                ReferenceNo,
                DownpaymentAmount,
                PaymentStatus,
                PaymentDeadline,
                Status
            FROM dbo.Reservation
            WHERE ReferenceNo = @ReferenceNo
        `);

        if (result.recordset.length === 0) {
            return res.status(404).json({
                message: "Reservation reference number not found."
            });
        }

        const reservation = result.recordset[0];

        if (
            reservation.Status === "Cancelled" ||
            reservation.PaymentStatus === "Expired"
        ) {
            return res.status(410).json({
                message: "This reservation has expired or been cancelled."
            });
        }

        if (reservation.PaymentStatus === "Verified") {
            return res.status(409).json({
                message: "Your payment has already been verified."
            });
        }

        if (reservation.PaymentStatus === "Submitted") {
            return res.status(409).json({
                message: "Your payment proof has already been submitted. Please wait for verification."
            });
        }

        if (reservation.PaymentStatus !== "Not Submitted") {
            return res.status(409).json({
                message: "Payment is not available for this reservation."
            });
        }

        const deadlineCheck = await new sql.Request()
            .input("ReferenceNo", sql.VarChar(20), referenceNo)
            .query(`
                SELECT CASE
                    WHEN PaymentDeadline > SYSDATETIME() THEN 1
                    ELSE 0
                END AS IsStillValid
                FROM dbo.Reservation
                WHERE ReferenceNo = @ReferenceNo
            `);

        if (deadlineCheck.recordset[0].IsStillValid === 0) {
            await new sql.Request()
                .input("ReferenceNo", sql.VarChar(20), referenceNo)
                .query(`
                    UPDATE dbo.Reservation
                    SET Status = 'Cancelled',
                        PaymentStatus = 'Expired'
                    WHERE ReferenceNo = @ReferenceNo
                      AND PaymentStatus = 'Not Submitted'
                `);

            return res.status(410).json({
                message: "The 30-minute payment deadline has passed. This reservation has expired."
            });
        }

        return res.json({
            success: true,
            reservation
        });

    } catch (error) {
        console.error("Payment lookup error:", error);
        return res.status(500).json({
            message: "Unable to retrieve reservation."
        });
    }
});


// SUBMIT GCASH PAYMENT PROOF
app.post(
    "/api/reservations/:referenceNo/payment",
    upload.single("paymentProof"),
    async (req, res) => {
        try {
            const { senderName, gcashReferenceNumber } = req.body;
            const referenceNo = req.params.referenceNo;

            // CHECK REQUIRED DETAILS
            if (
                !senderName ||
                !senderName.trim() ||
                !gcashReferenceNumber ||
                !gcashReferenceNumber.trim() ||
                !req.file
            ) {
                if (req.file) {
                    fs.unlinkSync(req.file.path);
                }

                return res.status(400).json({
                    message: "Please provide your GCash name, reference number, and payment screenshot."
                });
            }

            // UPDATE RESERVATION PAYMENT DETAILS
            const request = new sql.Request();

            request.input("ReferenceNo", sql.VarChar(20), referenceNo);
            request.input("SenderName", sql.NVarChar(100), senderName.trim());
            request.input(
                "GCashReferenceNumber",
                sql.NVarChar(100),
                gcashReferenceNumber.trim()
            );
            request.input("PaymentProofPath", sql.NVarChar(255), req.file.filename);

            const result = await request.query(`
                UPDATE dbo.Reservation
                SET
                    GCashSenderName = @SenderName,
                    GCashReferenceNumber = @GCashReferenceNumber,
                    PaymentProofPath = @PaymentProofPath,
                    PaymentSubmittedAt = SYSDATETIME(),
                    PaymentStatus = 'Submitted'
                WHERE ReferenceNo = @ReferenceNo
                  AND Status = 'Pending Payment'
                  AND PaymentStatus = 'Not Submitted'
                  AND PaymentDeadline > SYSDATETIME()
            `);

            if (result.rowsAffected[0] === 0) {
                fs.unlinkSync(req.file.path);

                return res.status(409).json({
                    message: "This reservation has expired or payment has already been submitted."
                });
            }

            return res.json({
                success: true,
                message: "Payment proof submitted successfully. Please wait for admin verification."
            });

        } catch (error) {
            if (req.file && fs.existsSync(req.file.path)) {
                fs.unlinkSync(req.file.path);
            }

            console.error("Payment submission error:", error);

            return res.status(500).json({
                message: "Unable to submit payment proof. Please try again."
            });
        }
    }
);


/* =================================
   FLOOR PLAN MANAGEMENT
================================= */

// GET ALL ACTIVE FLOOR PLAN ITEMS
app.get("/api/floor-plan", async (req, res) => {
    try {
        const result = await new sql.Request().query(`
            SELECT *
            FROM dbo.FloorPlanItem
            WHERE IsActive = 1
            ORDER BY ItemID ASC
        `);

        res.json(result.recordset);

    } catch (error) {
        console.error("Floor plan loading error:", error);
        res.status(500).json({
            message: "Unable to load floor plan."
        });
    }
});

// ADD NEW FLOOR PLAN ITEM
app.post("/api/floor-plan", requireAdmin, async (req, res) => {
    try {
        const {
            displayName,
            itemType,
            capacity,
            guestLimit,
            reservationFee,
            note,
            shapeType,
            positionX,
            positionY,
            itemWidth,
            itemHeight
        } = req.body;

        if (
            !displayName || !itemType || !capacity ||
            !Number.isInteger(Number(guestLimit)) ||
            Number(guestLimit) < 1 ||
            !Number.isFinite(Number(reservationFee)) ||
            Number(reservationFee) < 500
        ) {
            return res.status(400).json({
                message: "Please provide valid table details."
            });
        }

        if (!["Standard table", "VIP couch"].includes(itemType)) {
            return res.status(400).json({
                message: "Invalid floor plan item type."
            });
        }

        const shape = itemType === "VIP couch" ? "vip" : "circle";

        const result = await new sql.Request()
            .input("DisplayName", sql.NVarChar(100), displayName.trim())
            .input("ItemType", sql.NVarChar(30), itemType)
            .input("Capacity", sql.NVarChar(100), capacity.trim())
            .input("GuestLimit", sql.Int, Number(guestLimit))
            .input("ReservationFee", sql.Decimal(10, 2), Number(reservationFee))
            .input("Note", sql.NVarChar(500), note || "")
            .input("ShapeType", sql.NVarChar(20), shape)
            .input("PositionX", sql.Int, Number.isInteger(Number(positionX)) ? Number(positionX) : 400)
            .input("PositionY", sql.Int, Number.isInteger(Number(positionY)) ? Number(positionY) : 250)
            .input("ItemWidth", sql.Int, shape === "vip" ? 120 : 92)
            .input("ItemHeight", sql.Int, shape === "vip" ? 150 : 92)
            .query(`
                DECLARE @NewCode NVARCHAR(30);

                IF @ShapeType = 'vip'
                BEGIN
                    SELECT @NewCode = 'VIP-' + CAST(
                        ISNULL(MAX(ItemID), 0) + 1 AS NVARCHAR(20)
                    )
                    FROM dbo.FloorPlanItem;
                END
                ELSE
                BEGIN
                    SELECT @NewCode = 'T' + CAST(
                        ISNULL(MAX(ItemID), 0) + 1 AS NVARCHAR(20)
                    )
                    FROM dbo.FloorPlanItem;
                END;

                INSERT INTO dbo.FloorPlanItem (
                    TableCode, DisplayName, ItemType, Capacity,
                    GuestLimit, ReservationFee, Note, ShapeType,
                    PositionX, PositionY, ItemWidth, ItemHeight
                )
                OUTPUT INSERTED.*
                VALUES (
                    @NewCode, @DisplayName, @ItemType, @Capacity,
                    @GuestLimit, @ReservationFee, @Note, @ShapeType,
                    @PositionX, @PositionY, @ItemWidth, @ItemHeight
                );
            `);

        res.status(201).json({
            success: true,
            item: result.recordset[0]
        });

    } catch (error) {
        console.error("Add floor plan item error:", error);

        res.status(500).json({
            message: "Unable to add floor plan item."
        });
    }
});


// UPDATE FLOOR PLAN ITEM POSITION
app.patch("/api/floor-plan/:id/position", requireAdmin, async (req, res) => {
    try {
        const itemId = Number(req.params.id);
        const { positionX, positionY } = req.body;

        if (
            !Number.isInteger(itemId) ||
            !Number.isInteger(Number(positionX)) ||
            !Number.isInteger(Number(positionY)) ||
            Number(positionX) < 0 ||
            Number(positionX) > 800 ||
            Number(positionY) < 0 ||
            Number(positionY) > 460
        ) {
            return res.status(400).json({
                message: "Invalid floor plan position."
            });
        }

        const result = await new sql.Request()
            .input("ItemID", sql.Int, itemId)
            .input("PositionX", sql.Int, Number(positionX))
            .input("PositionY", sql.Int, Number(positionY))
            .query(`
                UPDATE dbo.FloorPlanItem
                SET
                    PositionX = @PositionX,
                    PositionY = @PositionY
                OUTPUT INSERTED.*
                WHERE ItemID = @ItemID
                  AND IsActive = 1
            `);

        if (result.recordset.length === 0) {
            return res.status(404).json({
                message: "Floor plan item not found."
            });
        }

        res.json({
            success: true,
            message: "Position saved successfully.",
            item: result.recordset[0]
        });

    } catch (error) {
        console.error("Floor plan position update error:", error);

        res.status(500).json({
            message: "Unable to save floor plan position."
        });
    }
});


// SAVE ALL FLOOR PLAN POSITIONS
app.post("/api/floor-plan/save-layout", requireAdmin, async (req, res) => {
    const positions = req.body.positions;

    if (!Array.isArray(positions) || positions.length > 100) {
        return res.status(400).json({
            message: "Invalid floor plan layout."
        });
    }

    const seenIds = new Set();

    for (const item of positions) {
        const id = Number(item.itemId);
        const x = Number(item.positionX);
        const y = Number(item.positionY);

        if (
            !Number.isInteger(id) ||
            seenIds.has(id) ||
            !Number.isInteger(x) ||
            !Number.isInteger(y) ||
            x < 0 || x > 800 ||
            y < 0 || y > 460
        ) {
            return res.status(400).json({
                message: "One or more positions are invalid."
            });
        }

        seenIds.add(id);
    }

    const transaction = new sql.Transaction();

    try {
        await transaction.begin();

        for (const item of positions) {
            await new sql.Request(transaction)
                .input("ItemID", sql.Int, Number(item.itemId))
                .input("PositionX", sql.Int, Number(item.positionX))
                .input("PositionY", sql.Int, Number(item.positionY))
                .query(`
                    UPDATE dbo.FloorPlanItem
                    SET PositionX = @PositionX,
                        PositionY = @PositionY
                    WHERE ItemID = @ItemID
                      AND IsActive = 1
                `);
        }

        await transaction.commit();

        res.json({
            success: true,
            message: "Floor plan layout saved successfully."
        });

    } catch (error) {
        await transaction.rollback();

        console.error("Save floor plan layout error:", error);

        res.status(500).json({
            message: "Unable to save floor plan layout."
        });
    }
});


// EDIT FLOOR PLAN ITEM DETAILS
app.put("/api/floor-plan/:id", requireAdmin, async (req, res) => {
    try {
        const itemId = Number(req.params.id);

        const {
            displayName,
            itemType,
            capacity,
            guestLimit,
            reservationFee,
            note
        } = req.body;

        if (
            !Number.isInteger(itemId) ||
            !displayName?.trim() ||
            !capacity?.trim() ||
            !Number.isInteger(Number(guestLimit)) ||
            Number(guestLimit) < 1 ||
            !Number.isFinite(Number(reservationFee)) ||
            Number(reservationFee) < 500 ||
            !["Standard table", "VIP couch"].includes(itemType)
        ) {
            return res.status(400).json({
                message: "Please provide valid table details."
            });
        }

        const shape = itemType === "VIP couch" ? "vip" : "circle";

        const result = await new sql.Request()
            .input("ItemID", sql.Int, itemId)
            .input("DisplayName", sql.NVarChar(100), displayName.trim())
            .input("ItemType", sql.NVarChar(30), itemType)
            .input("Capacity", sql.NVarChar(100), capacity.trim())
            .input("GuestLimit", sql.Int, Number(guestLimit))
            .input("ReservationFee", sql.Decimal(10, 2), Number(reservationFee))
            .input("Note", sql.NVarChar(500), note || "")
            .input("ShapeType", sql.NVarChar(20), shape)
            .query(`
                
UPDATE dbo.FloorPlanItem
SET
    DisplayName = @DisplayName,
    ItemType = @ItemType,
    Capacity = @Capacity,
    GuestLimit = @GuestLimit,
    ReservationFee = @ReservationFee,
    Note = @Note,
    ShapeType = @ShapeType,

    ItemWidth = CASE
        WHEN @ShapeType = 'vip' THEN 120
        ELSE 92
    END,

    ItemHeight = CASE
        WHEN @ShapeType = 'vip' THEN 150
        ELSE 92
    END

OUTPUT INSERTED.*
WHERE ItemID = @ItemID
  AND IsActive = 1

            `);

        if (!result.recordset.length) {
            return res.status(404).json({
                message: "Floor plan item not found."
            });
        }

        res.json({
            success: true,
            item: result.recordset[0]
        });

    } catch (error) {
        console.error("Edit floor plan item error:", error);

        res.status(500).json({
            message: "Unable to edit floor plan item."
        });
    }
});


// DELETE FLOOR PLAN ITEM (SOFT DELETE)
app.delete("/api/floor-plan/:id", requireAdmin, async (req, res) => {
    try {
        const itemId = Number(req.params.id);

        if (!Number.isInteger(itemId)) {
            return res.status(400).json({
                message: "Invalid floor plan item."
            });
        }

        const result = await new sql.Request()
            .input("ItemID", sql.Int, itemId)
            .query(`
                UPDATE dbo.FloorPlanItem
                SET IsActive = 0
                WHERE ItemID = @ItemID
                  AND IsActive = 1
            `);

        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({
                message: "Floor plan item not found."
            });
        }

        res.json({
            success: true,
            message: "Floor plan item deleted successfully."
        });

    } catch (error) {
        console.error("Delete floor plan item error:", error);

        res.status(500).json({
            message: "Unable to delete floor plan item."
        });
    }
});


// EDIT EMPLOYEE
app.put("/api/employees/:id", requireAdmin, async (req, res) => {
    try {
        const {
            employeeName,
            position,
            contactNumber,
            email,
            status
        } = req.body;

        const id = Number(req.params.id);

        if (
            !Number.isInteger(id) ||
            id < 1 ||
            !employeeName?.trim() ||
            !position?.trim()
        ) {
            return res.status(400).json({
                message: "Invalid employee details."
            });
        }

        if (status && !["Active", "Inactive"].includes(status)) {
            return res.status(400).json({
                message: "Invalid employee status."
            });
        }

        const result = await new sql.Request()
            .input("EmployeeID", sql.Int, id)
            .input("EmployeeName", sql.VarChar(100), employeeName.trim())
            .input("Position", sql.VarChar(50), position.trim())
            .input("ContactNumber", sql.VarChar(20), contactNumber || "")
            .input("Email", sql.VarChar(100), email || "")
            .input("Status", sql.VarChar(20), status || "Active")
            .query(`
                UPDATE dbo.Employee
                SET
                    EmployeeName = @EmployeeName,
                    Position = @Position,
                    ContactNumber = @ContactNumber,
                    Email = @Email,
                    Status = @Status
                WHERE EmployeeID = @EmployeeID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({
                message: "Employee not found."
            });
        }

        res.json({
            success: true,
            message: "Employee updated successfully!"
        });

    } catch (error) {
        console.error("Edit employee error:", error);

        res.status(500).json({
            message: "Unable to update employee."
        });
    }
});


// DELETE EMPLOYEE (SOFT DELETE)
app.delete("/api/employees/:id", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({
                message: "Invalid employee ID."
            });
        }

        const result = await new sql.Request()
            .input("EmployeeID", sql.Int, id)
            .query(`
                UPDATE dbo.Employee
                SET Status = 'Inactive'
                WHERE EmployeeID = @EmployeeID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({
                message: "Employee not found."
            });
        }

        res.json({
            success: true,
            message: "Employee deactivated successfully. Previous records are preserved."
        });

    } catch (error) {
        console.error("Delete employee error:", error);

        res.status(500).json({
            message: "Unable to deactivate employee."
        });
    }
});

/* ================================
   RESERVATION MANAGEMENT
================================ */

// UPDATE RESERVATION STATUS
app.patch("/api/reservations/:id/status", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { status } = req.body;

        const allowedStatuses = ["Pending", "Confirmed", "Cancelled"];

        if (!Number.isInteger(id) || id < 1 || !allowedStatuses.includes(status)) {
            return res.status(400).json({ message: "Invalid reservation ID or status." });
        }

        const result = await new sql.Request()
            .input("ReservationID", sql.Int, id)
            .input("Status", sql.VarChar(30), status)
            .query(`
                UPDATE Reservation
                SET Status = @Status
                WHERE ReservationID = @ReservationID;

                SELECT @@ROWCOUNT AS Affected;
            `);

        if (!result.recordset[0].Affected) {
            return res.status(404).json({ message: "Reservation not found." });
        }

        res.json({ message: "Reservation status updated successfully!" });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


// ADMIN LOGIN

app.post("/api/admin/login", async (req, res) => {
    try {
        const { username, password } = req.body;

        if (!username || !password) {
            return res.status(400).json({
                message: "Please enter your username and password."
            });
        }

        if (username !== process.env.ADMIN_USERNAME) {
            return res.status(401).json({
                message: "Invalid username or password."
            });
        }

        const validPassword = await bcrypt.compare(
            password,
            process.env.ADMIN_PASSWORD_HASH
        );

        if (!validPassword) {
            return res.status(401).json({
                message: "Invalid username or password."
            });
        }

        req.session.isAdmin = true;
        req.session.username = username;

        res.json({
            success: true,
            message: "Login successful."
        });

    } catch (error) {
        console.error("Admin login error:", error);

        res.status(500).json({
            message: "Login failed. Please try again."
        });
    }
});

// CHECK ADMIN SESSION

app.get("/api/admin/check", (req, res) => {
    if (req.session && req.session.isAdmin) {
        return res.json({
            authenticated: true,
            username: req.session.username
        });
    }

    res.status(401).json({
        authenticated: false
    });
});


// ADMIN LOGOUT

app.post("/api/admin/logout", (req, res) => {
    req.session.destroy((error) => {
        if (error) {
            return res.status(500).json({
                message: "Unable to log out."
            });
        }

        res.clearCookie("connect.sid");

        res.json({
            success: true,
            message: "Logged out successfully."
        });
    });
});

// AUTOMATICALLY CANCEL UNPAID RESERVATIONS
async function expireUnpaidReservations() {
    try {
        const result = await new sql.Request().query(`
            UPDATE dbo.Reservation
            SET
                Status = 'Cancelled',
                PaymentStatus = 'Expired'
            WHERE
                Status = 'Pending Payment'
                AND PaymentStatus = 'Not Submitted'
                AND PaymentDeadline <= SYSDATETIME()
        `);

        if (result.rowsAffected[0] > 0) {
            console.log(
                result.rowsAffected[0] +
                " unpaid reservation(s) automatically expired."
            );
        }

    } catch (error) {
        console.error("Reservation expiration error:", error.message);
    }
}


// START SERVER
async function startServer() {
    try {
        await sql.connect(config);
        console.log("Connected to FLUX_DB!");

        // Check expired reservations immediately
        await expireUnpaidReservations();

        // Check again every minute
        setInterval(expireUnpaidReservations, 60 * 1000);

        app.listen(process.env.PORT || 3000, () => {
            console.log("FLUX server running at http://localhost:3000");
        });

    } catch (error) {
        console.log("Cannot connect to SQL Server:", error.message);
    }
}

startServer();

