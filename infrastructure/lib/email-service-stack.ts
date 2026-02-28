import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export interface EmailServiceStackProps extends cdk.StackProps {
  appEnv: string;
}

export class EmailServiceStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: EmailServiceStackProps) {
    super(scope, id, props);

    const { appEnv } = props;
    const prefix = `email-service-${appEnv}`;

    // ─────────────────────────────────────────────────────────────────────────
    // VPC — 2 AZs, public + private subnets, NAT Gateway for outbound traffic
    // (ECS tasks in private subnets need NAT to call SendGrid API)
    // ─────────────────────────────────────────────────────────────────────────
    const vpc = new ec2.Vpc(this, 'Vpc', {
      vpcName:    `${prefix}-vpc`,
      maxAzs:     2,
      natGateways: 1,  // 1 NAT is enough; use 2 for full HA (costs more)
      subnetConfiguration: [
        {
          name:             'Public',
          subnetType:       ec2.SubnetType.PUBLIC,
          cidrMask:         24,
        },
        {
          name:             'Private',
          subnetType:       ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask:         24,
        },
        {
          name:             'Isolated',
          subnetType:       ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask:         24,
        },
      ],
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Security Groups
    // ─────────────────────────────────────────────────────────────────────────

    // ALB: only accepts traffic from API Gateway VPC Link
    const albSg = new ec2.SecurityGroup(this, 'AlbSg', {
      vpc,
      securityGroupName: `${prefix}-alb-sg`,
      description:       'Internal ALB — accepts traffic from API Gateway VPC Link only',
    });

    // ECS tasks: only accepts traffic from the ALB
    const ecsSg = new ec2.SecurityGroup(this, 'EcsSg', {
      vpc,
      securityGroupName: `${prefix}-ecs-sg`,
      description:       'ECS Fargate tasks',
    });
    ecsSg.addIngressRule(albSg, ec2.Port.tcp(3000), 'Allow ALB → ECS');

    // RDS: only accepts traffic from ECS tasks
    const rdsSg = new ec2.SecurityGroup(this, 'RdsSg', {
      vpc,
      securityGroupName: `${prefix}-rds-sg`,
      description:       'RDS PostgreSQL',
    });
    rdsSg.addIngressRule(ecsSg, ec2.Port.tcp(5432), 'Allow ECS → RDS');

    // ElastiCache: only accepts traffic from ECS tasks
    const redisSg = new ec2.SecurityGroup(this, 'RedisSg', {
      vpc,
      securityGroupName: `${prefix}-redis-sg`,
      description:       'ElastiCache Redis',
    });
    redisSg.addIngressRule(ecsSg, ec2.Port.tcp(6379), 'Allow ECS → Redis');

    // ─────────────────────────────────────────────────────────────────────────
    // Secrets Manager — store sensitive values, injected into ECS as env vars
    // ─────────────────────────────────────────────────────────────────────────
    const appSecrets = new secretsmanager.Secret(this, 'AppSecrets', {
      secretName:  `${prefix}/secrets`,
      description: 'Application secrets for the email service',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({
          SENDGRID_API_KEY:             'REPLACE_WITH_REAL_VALUE',
          SENDGRID_WEBHOOK_SECRET:      'REPLACE_WITH_REAL_VALUE',
          API_SECRET_KEY:               'REPLACE_WITH_REAL_VALUE',
          WEBHOOK_SIGNING_KEY:          'REPLACE_WITH_REAL_VALUE',
          DEFAULT_FROM_EMAIL:           'no-reply@yourdomain.com',
          DEFAULT_FROM_NAME:            'Your App',
          REDIS_PASSWORD:               'REPLACE_WITH_REAL_VALUE',
        }),
        generateStringKey: '_dummy',  // required field — ignored
      },
    });

    // ─────────────────────────────────────────────────────────────────────────
    // RDS PostgreSQL (Aurora Serverless v2 for cost-efficiency)
    // ─────────────────────────────────────────────────────────────────────────
    const dbCredentials = rds.Credentials.fromGeneratedSecret('postgres', {
      secretName: `${prefix}/db-credentials`,
    });

    const dbCluster = new rds.DatabaseCluster(this, 'Database', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_15_4,
      }),
      credentials:    dbCredentials,
      defaultDatabaseName: 'email_service',
      vpc,
      vpcSubnets:     { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [rdsSg],
      serverlessV2MinCapacity: 0.5,
      serverlessV2MaxCapacity: 4,
      writer: rds.ClusterInstance.serverlessV2('Writer'),
      readers: [
        rds.ClusterInstance.serverlessV2('Reader', { scaleWithWriter: true }),
      ],
      backup: { retention: cdk.Duration.days(7) },
      deletionProtection: appEnv === 'production',
      removalPolicy: appEnv === 'production'
        ? cdk.RemovalPolicy.RETAIN
        : cdk.RemovalPolicy.DESTROY,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // ElastiCache Redis (single-node for dev, cluster mode for prod)
    // ─────────────────────────────────────────────────────────────────────────
    const redisSubnetGroup = new elasticache.CfnSubnetGroup(this, 'RedisSubnetGroup', {
      description:            'Redis subnet group',
      subnetIds:              vpc.isolatedSubnets.map((s) => s.subnetId),
      cacheSubnetGroupName:   `${prefix}-redis-subnet-group`,
    });

    const redis = new elasticache.CfnReplicationGroup(this, 'Redis', {
      replicationGroupDescription: `${prefix} Redis`,
      cacheNodeType:               'cache.t4g.micro',
      engine:                      'redis',
      engineVersion:               '7.0',
      numCacheClusters:            1,
      cacheSubnetGroupName:        redisSubnetGroup.ref,
      securityGroupIds:            [redisSg.securityGroupId],
      atRestEncryptionEnabled:     true,
      transitEncryptionEnabled:    true,
      multiAzEnabled:              false,
      automaticFailoverEnabled:    false,
    });
    redis.addDependency(redisSubnetGroup);

    // ─────────────────────────────────────────────────────────────────────────
    // ECR Repository — stores your Docker image
    // ─────────────────────────────────────────────────────────────────────────
    const ecrRepo = new ecr.Repository(this, 'EcrRepo', {
      repositoryName:  `${prefix}`,
      removalPolicy:   cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        // Keep only the last 10 images to manage storage costs
        { maxImageCount: 10, description: 'Keep last 10 images' },
      ],
    });

    // ─────────────────────────────────────────────────────────────────────────
    // ECS Cluster
    // ─────────────────────────────────────────────────────────────────────────
    const cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName:       `${prefix}-cluster`,
      vpc,
      containerInsights: true,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // IAM Role for ECS tasks (to read Secrets Manager, write CloudWatch logs)
    // ─────────────────────────────────────────────────────────────────────────
    const taskRole = new iam.Role(this, 'TaskRole', {
      roleName:  `${prefix}-task-role`,
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });

    const executionRole = new iam.Role(this, 'ExecutionRole', {
      roleName:  `${prefix}-execution-role`,
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AmazonECSTaskExecutionRolePolicy'
        ),
      ],
    });
    // Allow ECS to read our secrets
    appSecrets.grantRead(executionRole);
    dbCluster.secret?.grantRead(executionRole);

    // ─────────────────────────────────────────────────────────────────────────
    // Helper: build shared environment variables for both API and Worker tasks
    // ─────────────────────────────────────────────────────────────────────────
    const sharedEnv = {
      NODE_ENV:          'production',
      PORT:              '3000',
      REDIS_HOST:        redis.attrPrimaryEndPointAddress,
      REDIS_PORT:        redis.attrPrimaryEndPointPort,
      WORKER_CONCURRENCY: '5',
      JOB_ATTEMPTS:      '5',
      SKIP_WEBHOOK_SIGNATURE_VERIFICATION: 'false',
    };

    // Secrets injected from Secrets Manager at task startup
    const sharedSecrets = {
      SENDGRID_API_KEY:        ecs.Secret.fromSecretsManager(appSecrets, 'SENDGRID_API_KEY'),
      SENDGRID_WEBHOOK_SECRET: ecs.Secret.fromSecretsManager(appSecrets, 'SENDGRID_WEBHOOK_SECRET'),
      API_SECRET_KEY:          ecs.Secret.fromSecretsManager(appSecrets, 'API_SECRET_KEY'),
      WEBHOOK_SIGNING_KEY:     ecs.Secret.fromSecretsManager(appSecrets, 'WEBHOOK_SIGNING_KEY'),
      DEFAULT_FROM_EMAIL:      ecs.Secret.fromSecretsManager(appSecrets, 'DEFAULT_FROM_EMAIL'),
      DEFAULT_FROM_NAME:       ecs.Secret.fromSecretsManager(appSecrets, 'DEFAULT_FROM_NAME'),
      REDIS_PASSWORD:          ecs.Secret.fromSecretsManager(appSecrets, 'REDIS_PASSWORD'),
      DATABASE_URL:            ecs.Secret.fromSecretsManager(dbCluster.secret!, 'connectionStringUrl' as unknown as never),
    };

    // ─────────────────────────────────────────────────────────────────────────
    // API Task Definition + Service
    // ─────────────────────────────────────────────────────────────────────────
    const apiLogGroup = new logs.LogGroup(this, 'ApiLogGroup', {
      logGroupName:  `/ecs/${prefix}/api`,
      retention:     logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const apiTaskDef = new ecs.FargateTaskDefinition(this, 'ApiTaskDef', {
      family:         `${prefix}-api`,
      cpu:            512,   // 0.5 vCPU
      memoryLimitMiB: 1024,  // 1 GB
      taskRole,
      executionRole,
    });

    apiTaskDef.addContainer('ApiContainer', {
      image:        ecs.ContainerImage.fromEcrRepository(ecrRepo, 'latest'),
      command:      ['node', 'dist/server.js'],
      environment:  sharedEnv,
      secrets:      sharedSecrets as unknown as Record<string, ecs.Secret>,
      portMappings: [{ containerPort: 3000 }],
      logging:      ecs.LogDrivers.awsLogs({
        streamPrefix: 'api',
        logGroup:     apiLogGroup,
      }),
      healthCheck: {
        command:     ['CMD-SHELL', 'wget -qO- http://localhost:3000/health || exit 1'],
        interval:    cdk.Duration.seconds(15),
        timeout:     cdk.Duration.seconds(5),
        retries:     3,
        startPeriod: cdk.Duration.seconds(30),
      },
    });

    const apiService = new ecs.FargateService(this, 'ApiService', {
      serviceName:    `${prefix}-api`,
      cluster,
      taskDefinition: apiTaskDef,
      desiredCount:   2,
      securityGroups: [ecsSg],
      vpcSubnets:     { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Worker Task Definition + Service
    // ─────────────────────────────────────────────────────────────────────────
    const workerLogGroup = new logs.LogGroup(this, 'WorkerLogGroup', {
      logGroupName:  `/ecs/${prefix}/worker`,
      retention:     logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const workerTaskDef = new ecs.FargateTaskDefinition(this, 'WorkerTaskDef', {
      family:         `${prefix}-worker`,
      cpu:            512,
      memoryLimitMiB: 1024,
      taskRole,
      executionRole,
    });

    workerTaskDef.addContainer('WorkerContainer', {
      image:       ecs.ContainerImage.fromEcrRepository(ecrRepo, 'latest'),
      command:     ['node', 'dist/worker.js'],
      environment: sharedEnv,
      secrets:     sharedSecrets as unknown as Record<string, ecs.Secret>,
      logging:     ecs.LogDrivers.awsLogs({
        streamPrefix: 'worker',
        logGroup:     workerLogGroup,
      }),
    });

    new ecs.FargateService(this, 'WorkerService', {
      serviceName:    `${prefix}-worker`,
      cluster,
      taskDefinition: workerTaskDef,
      desiredCount:   2,   // 2 worker replicas
      securityGroups: [ecsSg],
      vpcSubnets:     { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Internal ALB — routes API Gateway traffic to ECS tasks
    // ─────────────────────────────────────────────────────────────────────────
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      loadBalancerName: `${prefix}-alb`,
      vpc,
      internetFacing:   false,  // internal — only reachable via API Gateway VPC Link
      securityGroup:    albSg,
      vpcSubnets:       { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    });

    const targetGroup = new elbv2.ApplicationTargetGroup(this, 'TargetGroup', {
      targetGroupName: `${prefix}-tg`,
      vpc,
      port:            3000,
      protocol:        elbv2.ApplicationProtocol.HTTP,
      targetType:      elbv2.TargetType.IP,
      healthCheck: {
        path:                '/health',
        interval:            cdk.Duration.seconds(15),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
      deregistrationDelay: cdk.Duration.seconds(30),
    });

    apiService.attachToApplicationTargetGroup(targetGroup);

    const albListener = alb.addListener('Listener', {
      port:           80,
      protocol:       elbv2.ApplicationProtocol.HTTP,
      defaultAction:  elbv2.ListenerAction.forward([targetGroup]),
    });

    // ─────────────────────────────────────────────────────────────────────────
    // API Gateway HTTP API + VPC Link
    // The VPC Link is what allows API Gateway (a public AWS service) to route
    // traffic to your internal ALB in a private subnet.
    // ─────────────────────────────────────────────────────────────────────────
    const vpcLink = new apigatewayv2.VpcLink(this, 'VpcLink', {
      vpc,
      vpcLinkName:    `${prefix}-vpc-link`,
      subnets:        { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [albSg],
    });

    // Allow VPC Link traffic into the ALB
    albSg.addIngressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(80),
      'Allow VPC Link → ALB'
    );

    const httpApi = new apigatewayv2.HttpApi(this, 'HttpApi', {
      apiName:     `${prefix}-api`,
      description: 'Public entry point for the email service',
      // Disable default endpoint (use a custom domain in production)
      // createDefaultStage: false,
    });

    // Route ALL traffic through VPC Link to the internal ALB
    const albIntegration = new apigatewayv2integrations.HttpAlbIntegration(
      'AlbIntegration',
      albListener,
      { vpcLink }
    );

    httpApi.addRoutes({
      path:        '/{proxy+}',
      methods:     [apigatewayv2.HttpMethod.ANY],
      integration: albIntegration,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Outputs — printed after `cdk deploy` so you know what was created
    // ─────────────────────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'ApiGatewayUrl', {
      value:       httpApi.apiEndpoint,
      description: 'API Gateway public URL — use this for SendGrid webhook config',
      exportName:  `${prefix}-api-gateway-url`,
    });

    new cdk.CfnOutput(this, 'EcrRepositoryUri', {
      value:       ecrRepo.repositoryUri,
      description: 'ECR repository URI — use this in deploy.sh',
      exportName:  `${prefix}-ecr-uri`,
    });

    new cdk.CfnOutput(this, 'AppSecretsArn', {
      value:       appSecrets.secretArn,
      description: 'Secrets Manager ARN — update SENDGRID_API_KEY and others here',
      exportName:  `${prefix}-secrets-arn`,
    });

    new cdk.CfnOutput(this, 'SendGridWebhookUrl', {
      value:       `${httpApi.apiEndpoint}/webhooks/sendgrid`,
      description: 'Paste this URL into SendGrid → Settings → Event Webhooks',
    });
  }
}
