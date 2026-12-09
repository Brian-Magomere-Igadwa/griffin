import { useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardContent,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';

type Environment = { id: string; name: string; phase: string };
export default function ServicesPanel({
  environments,
  busy,
  create,
}: {
  environments: Environment[];
  busy: boolean;
  create: (body: unknown) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [environmentId, setEnvironment] = useState('');
  const [engine, setEngine] = useState('postgresql');
  return (
    <Box my={3}>
      <Card>
        <CardContent>
          <Typography variant="h5">Managed services</Typography>
          <Typography>
            Private PostgreSQL, S3-compatible storage, Valkey and RabbitMQ in
            your environment. Each service uses 1 GiB persistent storage and
            shares your existing resource budget. Deletion stops the service;
            data and credentials remain for operator recovery. These
            single-instance services are not highly available.
          </Typography>
          <Box my={2}>
            <TextField
              id="cloud-service-name"
              label="Service name"
              value={name}
              onChange={e => setName(e.target.value)}
              fullWidth
            />
          </Box>
          <Box my={2}>
            <TextField
              id="cloud-service-environment"
              label="Service environment"
              select
              value={environmentId}
              onChange={e => setEnvironment(e.target.value)}
              fullWidth
            >
              {environments
                .filter(e => e.phase === 'Ready')
                .map(e => (
                  <MenuItem key={e.id} value={e.id}>
                    {e.name}
                  </MenuItem>
                ))}
            </TextField>
          </Box>
          <Box my={2}>
            <TextField
              id="cloud-service-engine"
              label="Service engine"
              select
              value={engine}
              onChange={e => setEngine(e.target.value)}
              fullWidth
            >
              {[
                ['postgresql', 'PostgreSQL'],
                ['s3', 'S3-compatible object storage'],
                ['valkey', 'Valkey cache'],
                ['rabbitmq', 'RabbitMQ queue'],
              ].map(([key, label]) => (
                <MenuItem key={key} value={key}>
                  {label}
                </MenuItem>
              ))}
            </TextField>
          </Box>
          <Button
            color="primary"
            variant="contained"
            disabled={busy || !name || !environmentId}
            onClick={async () => {
              if (await create({ name, environmentId, engine })) setName('');
            }}
          >
            Create service
          </Button>
        </CardContent>
      </Card>
    </Box>
  );
}
