const { Client, logger, Variables } = require('camunda-external-task-client-js');
const axios = require('axios');
const { MongoClient } = require('mongodb');
const qs = require('querystring');

const config = {
    baseUrl: 'http://localhost:8080/engine-rest',
    orangeHRM: {
        url: 'http://localhost:8888/symfony/web/index.php',
        clientId: 'api_oauth_id',
        clientSecret: 'oauth_secret',
        grant_type: 'password',
        username: 'demouser',
        password: '*Safb02da42Demo$',
        scope: 'admin'
    },
    mongo: {
        url: 'mongodb://localhost:27017',
        dbName: 'bonus_archive',
        collection: 'records'
    }
};

const client = new Client({ baseUrl: config.baseUrl, use: logger, asyncResponseTimeout: 10000 });

async function getOrangeToken() {
    const body = qs.stringify({
        client_id: config.orangeHRM.clientId,
        client_secret: config.orangeHRM.clientSecret,
        grant_type: config.orangeHRM.grant_type,
        username: config.orangeHRM.username,
        password: config.orangeHRM.password,
        scope: config.orangeHRM.scope
    });
    const res = await axios.post(`${config.orangeHRM.url}/oauth/issueToken`, body, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    return res.data.access_token;
}

client.subscribe('verify-employee', async ({ task, taskService }) => {
    const employeeId = task.variables.get('employeeId');
    console.log(`[OrangeHRM] Verifying Employee ID ${employeeId}...`);

    try {
        const token = await getOrangeToken();

        const res = await axios.get(`${config.orangeHRM.url}/api/v1/employee/${employeeId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        const empName = res.data.data.fullName;
        console.log(`[OrangeHRM] Found: ${empName}`);

        const processVariables = new Variables();
        processVariables.set('employeeName', empName);
        processVariables.set('verificationStatus', 'Verified');

        await taskService.complete(task, processVariables);
    } catch (error) {
        console.error("[OrangeHRM] Failed:", error.message);
        await taskService.handleBpmnError(task, "EMPLOYEE_NOT_FOUND", "Could not find employee in OrangeHRM");
    }
});

client.subscribe('archive-bonus', async ({ task, taskService }) => {
    const employeeId = task.variables.get('employeeId');
    const bonusAmount = task.variables.get('bonusAmount');
    const year = task.variables.get('year');

    console.log(`[MongoDB] Archiving bonus for ${employeeId}...`);

    const mongoClient = new MongoClient(config.mongo.url);

    try {
        await mongoClient.connect();
        const db = mongoClient.db(config.mongo.dbName);
        const col = db.collection(config.mongo.collection);

        const record = {
            employeeId,
            bonusAmount,
            year
        };

        await col.insertOne(record);
        console.log(`[MongoDB] Successfully saved:`, record);

    } catch (error) {
        console.error("[MongoDB] Failed:", error.message);
        await taskService.handleFailure(task, { errorMessage: error.message });
    } finally {
        await mongoClient.close();
    }

    try {
        const token = await getOrangeToken();

        const body = qs.stringify({
            year: year,
            value: bonusAmount
        });

        console.log(`[OrangeHRM] Posting bonus value: ${bonusAmount}...`);

        await axios.post(`${config.orangeHRM.url}/api/v1/employee/${employeeId}/bonussalary`,
            body,
            {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Accept': 'application/json'
                }
            }
        );

        console.log(`[OrangeHRM] Bonus added successfully.`);

        await taskService.complete(task);
    } catch (error) {
        console.error("[OrangeHRM] Failed:", error.message);
        await taskService.handleBpmnError(task, "EMPLOYEE_NOT_FOUND", "Could not find employee in OrangeHRM");
    }
});
