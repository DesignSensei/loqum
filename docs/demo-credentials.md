# Loqum Demo — Credential and Configuration Tracker

Last updated: 21 December 2026

## 1. Environment Information

| Property                      | Value                      |
| ----------------------------- | -------------------------- |
| Environment                   | Demo                       |
| AWS Region                    | eu-west-1                  |
| Elastic Beanstalk Application | Loqum                      |
| Elastic Beanstalk Environment | loqum-demo                 |
| Application Domain            | https://demo.findloqum.com |
| Deployment Branch             | demo                       |
| Parameter Store Prefix        | /loqum/demo/               |
| Parameter Tier                | Standard                   |
| Parameter Type                | SecureString               |
| KMS Key                       | alias/aws/ssm              |

## 2. Configuration Summary

| Configuration                          | Count | Status             |
| -------------------------------------- | ----: | ------------------ |
| Elastic Beanstalk plain-text variables |    35 | Configured         |
| Parameter Store SecureStrings          |     8 | Created            |
| Deferred Dojah credentials             |     2 | Pending compliance |
| Parameter Store integration            |     8 | Pending            |
| Application runtime verification       |     — | Pending            |

## 3. Sensitive Credentials — AWS Parameter Store

All parameters use the `/loqum/demo/` prefix.

| Parameter Name              | Creation Status | Integration Status |
| --------------------------- | --------------- | ------------------ |
| RESEND_API_KEY              | Created         | Pending            |
| MONGO_URI                   | Created         | Pending            |
| SESSION_SECRET              | Created         | Pending            |
| NIN_HASH_SECRET             | Created         | Pending            |
| SENSITIVE_ACTION_OTP_SECRET | Created         | Pending            |
| GOOGLE_CLIENT_SECRET        | Created         | Pending            |
| PAYSTACK_SECRET_KEY         | Created         | Pending            |
| NINJA_SECRET_KEY            | Created         | Pending            |
| DOJAH_SECRET_KEY            | Deferred        | Pending compliance |

Eight parameters have been created successfully.

Their existence in Parameter Store does not establish that
Elastic Beanstalk can retrieve them or that the application
can successfully use them.

## 4. Elastic Beanstalk — Plain-Text Environment Variables

All 35 properties below have been confirmed in the Elastic
Beanstalk environment configuration.

### 4.1 Application Environment

| Variable | Configured Value |
| -------- | ---------------- |
| NODE_ENV | production       |
| APP_ENV  | demo             |
| PORT     | 8080             |

### 4.2 Application URLs

| Variable     | Configured Value           |
| ------------ | -------------------------- |
| APP_BASE_URL | https://demo.findloqum.com |
| BASE_URL     | https://demo.findloqum.com |
| CLIENT_URL   | https://demo.findloqum.com |

### 4.3 Background Jobs

| Variable                | Configured Value |
| ----------------------- | ---------------- |
| BACKGROUND_JOBS_ENABLED | false            |

### 4.4 Database Configuration

| Variable                    | Configured Value |
| --------------------------- | ---------------- |
| LOQUM_MANAGED_MODEL_INDEXES | true             |

### 4.5 Application Security

| Variable              | Configured Value |
| --------------------- | ---------------- |
| SESSION_COOKIE_SECURE | true             |
| DEV_LOG_OTP           | false            |

### 4.6 Business Registration

| Variable                                   | Configured Value |
| ------------------------------------------ | ---------------- |
| LOQUM_REPEAT_BUSINESS_REGISTRATION_ENABLED | true             |

### 4.7 File Storage

| Variable              | Configured Value |
| --------------------- | ---------------- |
| FILE_STORAGE_DRIVER   | s3               |
| PRIVATE_UPLOAD_ROOT   | storage/uploads  |
| AWS_REGION            | eu-west-1        |
| AWS_S3_PRIVATE_BUCKET | Configured       |

### 4.8 Email

| Variable   | Configured Value       |
| ---------- | ---------------------- |
| EMAIL_FROM | security@findloqum.com |

### 4.9 Google Authentication and Maps

| Variable                | Configured Value                                |
| ----------------------- | ----------------------------------------------- |
| GOOGLE_CLIENT_ID        | Configured                                      |
| GOOGLE_CALLBACK_URL     | https://demo.findloqum.com/auth/google/callback |
| GOOGLE_MAPS_BROWSER_KEY | Configured                                      |

### 4.10 Paystack

| Variable                       | Configured Value |
| ------------------------------ | ---------------- |
| PAYSTACK_DVA_PREFERRED_BANK    | test-bank        |
| ALLOW_DVA_IMMEDIATE_TEST_RETRY | false            |

### 4.11 Verification Configuration

| Variable                       | Configured Value |
| ------------------------------ | ---------------- |
| VERIFICATION_ENABLED           | true             |
| IDENTITY_VERIFICATION_PROVIDER | ninja            |
| CAC_VERIFICATION_PROVIDER      | ninja            |

### 4.12 Onboarding Verification

| Variable                       | Configured Value |
| ------------------------------ | ---------------- |
| ALLOW_SANDBOX_ONBOARDING       | false            |
| NIN_ONBOARDING_LOOKUPS_ENABLED | false            |
| CAC_ONBOARDING_LOOKUPS_ENABLED | false            |

### 4.13 Ninja Verification

| Variable                            | Configured Value |
| ----------------------------------- | ---------------- |
| NINJA_ENV                           | sandbox          |
| NINJA_PRODUCTION_ENABLED            | false            |
| NINJA_NIN_FULL_NAME_PREVIEW_ALLOWED | false            |

### 4.14 Dojah Verification

| Variable                            | Configured Value |
| ----------------------------------- | ---------------- |
| DOJAH_ENV                           | sandbox          |
| DOJAH_ALLOW_PRODUCTION              | false            |
| DOJAH_LOOKUPS_ENABLED               | false            |
| DOJAH_NIN_FULL_NAME_PREVIEW_ALLOWED | false            |

### 4.15 Puppeteer

| Variable                | Configured Value |
| ----------------------- | ---------------- |
| PUPPETEER_SKIP_DOWNLOAD | true             |

## 5. Deferred Credentials and Configuration

### 5.1 Dojah

Status: Deferred pending compliance and account activation.

| Variable         | Destination                    | Status   |
| ---------------- | ------------------------------ | -------- |
| DOJAH_SECRET_KEY | Parameter Store — SecureString | Deferred |
| DOJAH_APP_ID     | Elastic Beanstalk — Plain text | Deferred |

Outstanding actions:

- [ ] Complete Dojah compliance requirements.
- [ ] Confirm sandbox access and funding requirements.
- [ ] Obtain Dojah sandbox secret key.
- [ ] Obtain Dojah application ID.
- [ ] Create `/loqum/demo/DOJAH_SECRET_KEY` in Parameter Store.
- [ ] Grant the application access to the parameter.
- [ ] Reference the parameter in Elastic Beanstalk.
- [ ] Configure DOJAH_APP_ID in Elastic Beanstalk.
- [ ] Test sandbox NIN verification.
- [ ] Test sandbox CAC verification.
- [ ] Enable lookups when ready for controlled testing.
- [ ] Confirm provider-independent sandbox isolation.

Maintain the following configuration until activation:

    DOJAH_ENV=sandbox
    DOJAH_ALLOW_PRODUCTION=false
    DOJAH_LOOKUPS_ENABLED=false
    DOJAH_NIN_FULL_NAME_PREVIEW_ALLOWED=false

Do not create dummy credentials while awaiting compliance.

## 6. Integration and Verification Checklist

### 6.1 Google OAuth

- [x] Create GOOGLE_CLIENT_SECRET in Parameter Store.
- [x] Configure GOOGLE_CLIENT_ID in Elastic Beanstalk.
- [x] Configure GOOGLE_CALLBACK_URL in Elastic Beanstalk.
- [ ] Connect GOOGLE_CLIENT_SECRET to Elastic Beanstalk.
- [ ] Confirm that the client ID and secret belong to the same OAuth client.
- [ ] Confirm the authorised redirect URI in Google Cloud Console.
- [ ] Test Google registration.
- [ ] Test Google login.

Expected callback URL:

    https://demo.findloqum.com/auth/google/callback

### 6.2 Google Maps

- [x] Obtain GOOGLE_MAPS_BROWSER_KEY.
- [x] Configure the browser key in Elastic Beanstalk.
- [ ] Confirm website restrictions in Google Cloud Console.
- [ ] Restrict the key to required Google Maps APIs.
- [ ] Verify map functionality.
- [ ] Review API usage quotas and billing alerts.

Expected authorised website:

    https://demo.findloqum.com/*

### 6.3 MongoDB Atlas

- [x] Create MONGO_URI in Parameter Store.
- [ ] Connect MONGO_URI to Elastic Beanstalk.
- [ ] Confirm the connection targets loqum_demo.
- [ ] Confirm MongoDB Atlas network access.
- [ ] Verify successful database connectivity.
- [ ] Confirm managed model indexes are prepared.
- [ ] Confirm required platform settings are seeded.
- [ ] Verify database transaction support.
- [ ] Confirm demo and production database isolation.

### 6.4 Application Security

- [x] Create an independent demo SESSION_SECRET.
- [x] Create an independent demo NIN_HASH_SECRET.
- [x] Create an independent demo SENSITIVE_ACTION_OTP_SECRET.
- [x] Configure SESSION_COOKIE_SECURE=true.
- [x] Configure DEV_LOG_OTP=false.
- [ ] Connect all security parameters to Elastic Beanstalk.
- [ ] Verify HTTPS availability.
- [ ] Verify secure session cookie behaviour.
- [ ] Verify session persistence across application restarts.
- [ ] Verify sensitive-action OTP generation and validation.
- [ ] Confirm compatibility with any existing NIN hash evidence.

### 6.5 Resend Email

- [x] Create RESEND_API_KEY in Parameter Store.
- [x] Configure EMAIL_FROM in Elastic Beanstalk.
- [ ] Connect RESEND_API_KEY to Elastic Beanstalk.
- [ ] Confirm sender domain verification.
- [ ] Verify application startup without Resend credential errors.
- [ ] Test registration emails.
- [ ] Test password reset emails.
- [ ] Test sensitive-action OTP delivery.

### 6.6 AWS S3 Private Storage

- [x] Configure FILE_STORAGE_DRIVER=s3.
- [x] Configure AWS_REGION.
- [x] Configure AWS_S3_PRIVATE_BUCKET.
- [ ] Confirm EC2 instance role access to the private bucket.
- [ ] Confirm public access remains blocked.
- [ ] Test authorised file uploads.
- [ ] Test authorised file retrieval.
- [ ] Verify unauthorised file access is rejected.
- [ ] Confirm separation from the deployment package bucket.

### 6.7 Ninja Verification

- [x] Create NINJA_SECRET_KEY in Parameter Store.
- [x] Configure NINJA_ENV=sandbox.
- [x] Disable Ninja production access.
- [x] Disable full NIN name previews.
- [x] Remove unused hosted KYC configuration variables locally.
- [x] Remove unused hosted KYC service functionality locally.
- [x] Validate modified service syntax.
- [x] Confirm modified verification services load successfully.
- [ ] Connect NINJA_SECRET_KEY to Elastic Beanstalk.
- [ ] Deploy the hosted KYC cleanup.
- [ ] Test direct NIN registry lookup.
- [ ] Test legal-name prepopulation.
- [ ] Test applicant name acknowledgement.
- [ ] Test CAC registration lookup.
- [ ] Test professional licence name matching.
- [ ] Test professional administrative approval.
- [ ] Verify sandbox identity isolation.

Hosted KYC and biometric verification are excluded from
the current implementation.

The following variables have been intentionally removed:

- NINJA_KYC_FLOW_ID
- NINJA_KYC_WEBHOOK_SECRET

Direct registry-name retrieval must remain distinct from
identity-holder authentication.

### 6.8 Paystack

- [x] Create PAYSTACK_SECRET_KEY using test credentials.
- [x] Configure PAYSTACK_DVA_PREFERRED_BANK=test-bank.
- [x] Configure ALLOW_DVA_IMMEDIATE_TEST_RETRY=false.
- [ ] Connect PAYSTACK_SECRET_KEY to Elastic Beanstalk.
- [ ] Configure the hosted webhook endpoint in Paystack.
- [ ] Verify webhook signature validation.
- [ ] Test dedicated virtual account provisioning.
- [ ] Test employer wallet funding.
- [ ] Test payment reconciliation.
- [ ] Test duplicate payment event handling.
- [ ] Review background job configuration.
- [ ] Confirm live payment credentials remain inaccessible.

Expected webhook URL:

    https://demo.findloqum.com/webhook/paystack

### 6.9 Puppeteer

- [x] Configure PUPPETEER_SKIP_DOWNLOAD=true.
- [ ] Confirm compatible browser availability on the instance.
- [ ] Configure the browser executable path if required.
- [ ] Test PDF generation and browser-dependent functionality.

### 6.10 Background Jobs

- [x] Configure BACKGROUND_JOBS_ENABLED=false.
- [ ] Review hosted demo scheduler requirements.
- [ ] Confirm database connectivity and required indexes.
- [ ] Confirm payment provider sandbox configuration.
- [ ] Verify protection against duplicate job execution.
- [ ] Enable background jobs when appropriate.
- [ ] Verify DVA reconciliation.
- [ ] Verify provider event retries.
- [ ] Monitor scheduler execution logs.

## 7. Elastic Beanstalk Parameter Store Integration

### 7.1 IAM Configuration

- [ ] Identify the EC2 instance profile.
- [ ] Identify the associated IAM role.
- [ ] Grant access to the required demo parameters.
- [ ] Confirm access to encrypted parameter values.
- [ ] Restrict access to the appropriate demo parameters.
- [ ] Confirm production parameters remain inaccessible.
- [ ] Keep deployment and application runtime permissions separate.

### 7.2 Environment Variable Mapping

| Environment Variable        | Parameter Store Path                    | Status   |
| --------------------------- | --------------------------------------- | -------- |
| MONGO_URI                   | /loqum/demo/MONGO_URI                   | Pending  |
| SESSION_SECRET              | /loqum/demo/SESSION_SECRET              | Pending  |
| NIN_HASH_SECRET             | /loqum/demo/NIN_HASH_SECRET             | Pending  |
| SENSITIVE_ACTION_OTP_SECRET | /loqum/demo/SENSITIVE_ACTION_OTP_SECRET | Pending  |
| RESEND_API_KEY              | /loqum/demo/RESEND_API_KEY              | Pending  |
| GOOGLE_CLIENT_SECRET        | /loqum/demo/GOOGLE_CLIENT_SECRET        | Pending  |
| PAYSTACK_SECRET_KEY         | /loqum/demo/PAYSTACK_SECRET_KEY         | Pending  |
| NINJA_SECRET_KEY            | /loqum/demo/NINJA_SECRET_KEY            | Pending  |
| DOJAH_SECRET_KEY            | /loqum/demo/DOJAH_SECRET_KEY            | Deferred |

### 7.3 Application Startup

- [ ] Configure all eight available parameter references.
- [ ] Apply Elastic Beanstalk configuration changes.
- [ ] Confirm successful application startup.
- [ ] Confirm successful MongoDB connectivity.
- [ ] Confirm the application listens on the expected port.
- [ ] Confirm Nginx can communicate with Node.js.
- [ ] Confirm the application no longer returns HTTP 502.
- [ ] Confirm the expected application version is running.
- [ ] Confirm Elastic Beanstalk environment health.
- [ ] Test the application through the configured HTTPS domain.

## 8. Deployment Pipeline

### 8.1 Completed Configuration

- [x] Configure GitHub Actions OIDC authentication.
- [x] Create demo-specific IAM deployment role.
- [x] Restrict GitHub deployment trust to the demo branch.
- [x] Configure GitHub repository deployment variables.
- [x] Configure deployment package creation.
- [x] Configure S3 deployment package uploads.
- [x] Confirm Elastic Beanstalk application version creation.
- [x] Confirm manual application deployment through AWS Console.

### 8.2 Outstanding Configuration

- [ ] Resolve automated deployment failures.
- [ ] Review and reduce unnecessary deployment IAM permissions.
- [ ] Update deprecated GitHub Actions dependencies.
- [ ] Verify the intended application version after deployment.
- [ ] Verify Elastic Beanstalk environment health.
- [ ] Add an HTTP application availability check.
- [ ] Prevent failed deployments from reporting workflow success.
- [ ] Confirm successful end-to-end automated deployment.

## 9. Production Preparation

Production credentials must be configured independently under:

    /loqum/production/

### 9.1 Production Credentials

- [ ] Create a dedicated production MongoDB connection URI.
- [ ] Generate an independent production session secret.
- [ ] Generate an independent production NIN hashing secret.
- [ ] Generate an independent production OTP secret.
- [ ] Configure production Resend credentials.
- [ ] Configure production Google OAuth credentials.
- [ ] Configure production Google Maps restrictions.
- [ ] Configure Paystack live credentials.
- [ ] Configure approved production verification providers.
- [ ] Configure production-specific private file storage.

### 9.2 Production Security and Isolation

- [ ] Configure production-specific IAM permissions.
- [ ] Confirm isolation from demo and sandbox resources.
- [ ] Confirm production database access restrictions.
- [ ] Disable sandbox onboarding.
- [ ] Disable all test-only payment behaviour.
- [ ] Disable development OTP logging.
- [ ] Confirm production HTTPS configuration.
- [ ] Confirm secure session cookies.
- [ ] Review credential rotation procedures.
- [ ] Review infrastructure monitoring and billing alerts.
- [ ] Confirm production deployment approval controls.

## 10. Credential Management Rules

- Never store actual secret values in this document.
- Never commit populated .env files to Git.
- Never commit credentials or database connection strings.
- Never use dummy credentials to represent unavailable secrets.
- Keep deferred credentials unconfigured until available.
- Maintain separate local, demo and production credentials.
- Use SecureString for sensitive Parameter Store values.
- Keep non-sensitive configuration in Elastic Beanstalk.
- Restrict browser-exposed API keys appropriately.
- Use IAM roles for AWS application access.
- Avoid permanent AWS access keys within application configuration.
- Refresh the Elastic Beanstalk application environment after
  updating referenced parameter values.
- Verify application functionality following credential changes.
- Avoid rotating NIN_HASH_SECRET without assessing existing
  identity evidence and planning any required migration.
- Sandbox verification must never confer production identity
  verification or live-payment privileges.
- Record outstanding configuration changes in this document.

## 11. Update History

| Date       | Update                                                                       |
| ---------- | ---------------------------------------------------------------------------- |
| 2026-12-21 | Created initial credential tracker.                                          |
| 2026-12-21 | Confirmed 35 Elastic Beanstalk plain-text environment properties.            |
| 2026-12-21 | Confirmed eight Standard SecureString parameters.                            |
| 2026-12-21 | Confirmed Google Client ID, callback URL and Maps browser key configuration. |
| 2026-12-21 | Deferred Dojah credentials pending compliance.                               |
| 2026-12-21 | Removed unused Ninja hosted KYC functionality locally.                       |
| 2026-12-21 | Confirmed verification service syntax and module loading.                    |
| 2026-12-21 | Parameter Store integration and runtime verification remain pending.         |
